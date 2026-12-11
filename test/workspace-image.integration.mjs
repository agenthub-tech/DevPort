import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execute } from '../src/process.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { Runtime, workspaceShellEnvironment } from '../src/runtime.mjs';
import { AppServer } from '../src/app-server.mjs';

test('真实开发镜像以非root、只读根文件系统编译运行Java和Maven项目', { timeout: 660000 }, async context => {
  const container = `devport-java-smoke-${randomUUID()}`;
  let completed = false;
  context.after(async () => {
    if (!completed) {
      const logs = await execute('docker', ['logs', '--tail', '25', container]).catch(error => ({ stderr: error.message }));
      context.diagnostic((logs.stdout || '') + (logs.stderr || ''));
    }
    try { await execute('docker', ['rm', '--force', container]); }
    catch (error) { if (!/No such (object|container)/i.test(error.message)) throw error; }
  });
  const script = `
test "$(id -u)" != 0
test -x "$JAVA_HOME/bin/javac"
test -r /usr/share/doc/devport/LICENSE
node --version
python3 --version
codex --version
java -version
javac -version
mvn -version
mkdir -p /workspace/smoke/src/main/java "$GRADLE_USER_HOME" "$MAVEN_USER_HOME"
cd /workspace/smoke
printf '%s\\n' 'public class Smoke { public static void main(String[] arguments) { System.out.println("JAVA_OK_中文"); } }' > src/main/java/Smoke.java
printf '%s\\n' '<project><modelVersion>4.0.0</modelVersion><groupId>test.devport</groupId><artifactId>smoke</artifactId><version>1.0</version><properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target></properties></project>' > pom.xml
javac -d /workspace/classes src/main/java/Smoke.java
java -cp /workspace/classes Smoke
mvn -B org.apache.maven.plugins:maven-compiler-plugin:3.13.0:compile
java -cp target/classes Smoke
test -d /workspace/.cache/maven/repository/org/apache/maven/plugins
printf '%s\\n' JAVA_MAVEN_CACHE_OK
`;
  const result = await execute('docker', ['run', '--name', container, '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory', '2g', '--cpus', '2', '--pids-limit', '256', '--tmpfs', '/workspace:rw,nosuid,nodev,mode=1777,size=512m', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m', defaultWorkspaceImage, 'sh', '-eu', '-c', script], { timeout: 600000, acceptCodes: [0, 1] });
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal((result.stdout.match(/JAVA_OK_中文/g) || []).length, 2);
  assert.match(result.stdout, /BUILD SUCCESS/);
  assert.match(result.stdout, /JAVA_MAVEN_CACHE_OK/);
  completed = true;
});

test('真实Codex 0.146接受构建环境白名单，不调用模型', { timeout: 60000 }, async context => {
  const container = `devport-java-policy-${randomUUID()}`;
  let client;
  context.after(async () => {
    client?.close();
    try { await execute('docker', ['rm', '--force', container]); }
    catch (error) { if (!/No such (object|container)/i.test(error.message)) throw error; }
  });
  await execute('docker', ['run', '--detach', '--name', container, '--network', 'none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory', '1g', '--cpus', '1', '--pids-limit', '128', '--tmpfs', '/workspace:rw,mode=1777', '--tmpfs', '/tmp:rw,mode=1777', '--tmpfs', '/home/node/.codex:rw,mode=1777', defaultWorkspaceImage]);
  await execute('docker', ['exec', container, 'mkdir', '-p', '/workspace/repos']);
  const runtime = new Runtime({ mode: 'docker' });
  client = new AppServer(runtime.appServer({ container }, { apiKey: 'test-no-model-calls', model: 'test-only', baseUrl: 'https://example.invalid/v1' }));
  await client.start();
  const result = await client.request('config/read', { includeLayers: false });
  assert.equal(result.config.shell_environment_policy.inherit, 'core');
  for (const [name, value] of Object.entries(workspaceShellEnvironment)) assert.equal(result.config.shell_environment_policy.set[name], value);
  assert.equal(result.config.shell_environment_policy.set.CODEX_API_KEY, undefined);
});
