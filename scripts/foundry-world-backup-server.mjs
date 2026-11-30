import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

function within(root,path) {
  const rel=relative(root,path);
  return rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);
}

export async function installWorldBackupDownload(express, {appRoot,dataRoot,worldId,archivePath,assistantIds=[]}) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(worldId??'') || !/\.zip$/i.test(archivePath??'') ||
      assistantIds.some(id=>!/^[a-z0-9]{16}$/i.test(id))) throw Error('Invalid world, ZIP path or Assistant GM account IDs.');
  const archive=await realpath(archivePath);
  const publicRoots=await Promise.all([realpath(join(dataRoot,'Data')),realpath(join(appRoot,'public'))]);
  if (publicRoots.some(root=>within(root,archive))) throw Error('Store the full world ZIP outside publicly served Foundry folders.');

  const allowedAssistants=new Set(assistantIds);
  const route='/'+(express.routePrefix??'').split('/').filter(Boolean).concat('tome-world-backup','download').join('/');
  const download=async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.set('Cross-Origin-Resource-Policy','same-origin');
    res.set('X-Content-Type-Options','nosniff');
    const site=req.get('Sec-Fetch-Site');
    if (site&&site!=='same-origin'&&site!=='none') return res.sendStatus(403);
    const world=globalThis.game?.world;
    if (!globalThis.game?.ready||world?.id!==worldId) return res.sendStatus(404);
    const sessionUser=()=>express.sessions.get(req,res)?.worlds?.[worldId];
    const userId=sessionUser();
    if (!userId) return res.sendStatus(401);
    const user=await globalThis.db.User.findOne({_id:userId});
    if (!user || !(user.hasRole('GAMEMASTER',{exact:true}) ||
        (user.hasRole('ASSISTANT',{exact:true})&&allowedAssistants.has(userId)))) return res.sendStatus(403);
    if (!globalThis.game?.ready||globalThis.game.world!==world||sessionUser()!==userId) return res.sendStatus(403);

    const file=await open(archive,'r');
    try {
      const stat=await file.stat(), header=Buffer.alloc(4);
      await file.read(header,0,header.length,0);
      if (!stat.isFile() || header.readUInt32LE()!==0x04034b50) return res.sendStatus(404);
      res.set('Content-Type','application/zip');
      res.set('Content-Disposition',`attachment; filename="${worldId}-full-world.zip"`);
      res.set('Content-Length',String(stat.size));
      if (req.method==='HEAD') return res.end();
      await pipeline(file.createReadStream({start:0,autoClose:false}),res);
    } finally { await file.close(); }
  };
  const handle=(req,res)=>void download(req,res).catch(()=>{
    if (res.headersSent || res.destroyed) return;
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Disposition');
    res.removeHeader('Content-Type');
    res.sendStatus(503);
  });
  express.app.route(route).head(handle).get(handle);
}
