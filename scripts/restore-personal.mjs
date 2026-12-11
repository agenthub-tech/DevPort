import { restorePersonal } from '../src/backup.mjs';
const [archive, directory] = process.argv.slice(2);
if (!archive || !directory) throw new Error('用法：restore <备份文件.tgz> <空的目标目录>');
console.log(JSON.stringify(await restorePersonal(archive, directory), null, 2));
