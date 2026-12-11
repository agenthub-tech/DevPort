import { localAccess } from '../src/personal-access.mjs';
import { personalDataDirectory } from '../src/personal-directory.mjs';

const args = process.argv.slice(2);
if (args.some(argument => !argument.startsWith('--data='))) throw new Error('用法：npm run reset-password -- --data=原数据目录');
const dataDir = await personalDataDirectory(args.find(argument => argument.startsWith('--data='))?.slice(7));
try {
  const link = await localAccess(dataDir, 'recovery');
  console.log('在浏览器打开以下链接设置密码（10 分钟有效，仅限本人，一次使用）：');
  console.log(link);
} catch (error) {
  console.error(`无法生成重置链接：${error.code === 'ENOENT' ? '请先用原数据目录启动个人服务。' : error.message}`);
  process.exitCode = 1;
}
