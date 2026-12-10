import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installWorldBackupDownload } from './foundry-world-backup-server.mjs';

const args=process.argv.slice(2);
const separator=args.indexOf('--');
const [appRoot,dataRoot,worldId,fullPath,...backupOptions]=separator<0?args:args.slice(0,separator);
const dataOption=backupOptions.indexOf('--data-archive');
const dataArchivePath=dataOption<0?undefined:backupOptions.splice(dataOption,2)[1];
const assistantIds=backupOptions;
const archivePath=fullPath==='-'?undefined:fullPath;
if (!appRoot||!dataRoot||!worldId||(!archivePath&&!dataArchivePath)||(dataOption>=0&&!dataArchivePath)) {
  throw Error('Usage: node serve-foundry-world-backup.mjs FOUNDRY_APP USER_DATA WORLD_ID [FULL.zip or -] [--data-archive DATA.zip] [ASSISTANT_USER_ID ...] [-- FOUNDRY_OPTIONS]');
}
const root=await realpath(appRoot), data=await realpath(dataRoot);
const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
const build=`${manifest.release?.generation}.${manifest.release?.build}`;
if (!['13.351','14.371'].includes(build)) throw Error('The backup launcher supports Foundry 13.351 and 14.371.');
if (Number(process.versions.node.split('.')[0])<manifest.release.node_version) throw Error('Use the Node.js version required by your Foundry installation.');
const options=separator<0?[]:args.slice(separator+1);
if (options.some(option=>/^--(?:dataPath|world)(?:=|$)/i.test(option))) throw Error('Use the fixed data directory and world arguments.');
const dataArgument='--dataPath='+data;
process.env.FOUNDRY_VTT_DATA_PATH=data;
const load=path=>import(pathToFileURL(join(root,path)));
await load('common/primitives/_module.mjs');
await load('common/server.mjs');
const {default:initialize}=await load('dist/init.mjs');
const {default:Express}=await load('dist/server/express.mjs');
const listen=Express.prototype.listen;
Express.prototype.listen=async function(...params) {
  await installWorldBackupDownload(this,{appRoot:root,dataRoot:data,worldId,archivePath,dataArchivePath,assistantIds});
  return listen.apply(this,params);
};
await initialize({root,args:[dataArgument,'--world='+worldId,...options]});
