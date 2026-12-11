import {loadTokenImage,normalizeTokenArt,paintToken,paintTokenEffect,TOKEN_ART_FLAG} from './token-art.mjs';
import {FRAME_ANIMATION_DURATION} from './token-frame-effects.mjs';
import {loadFrameArtwork} from './token-frame-materials.mjs';
import {FRAME_SILHOUETTES} from './token-frame-shapes.mjs';

const active=new Map();
let ticker=null;

function animationFor(token) {
  const {document,mesh}=token;
  if(!mesh||mesh.destroyed||document.hidden&&!game.user.isGM)return null;
  const actor=document.baseActor??token.actor;
  const saved=actor?.flags?.['adventurers-tome']?.[TOKEN_ART_FLAG];
  const src=document.texture?.src;
  if(!saved||!src)return null;
  const image=saved.canvasAnimation?.image===src?src
    : saved.tokenPoster?.video===src&&/\.webm(?:$|[?#])/i.test(src)?saved.tokenPoster.image:null;
  if(!image)return null;
  const {frame,framing}=normalizeTokenArt(saved.framing,saved.frame);
  if(frame.effect==='none')return null;
  return {image,legacySource:image!==src?saved.source:null,frame,framing};
}

function release(token) {
  const state=active.get(token);
  if(!state)return;
  active.delete(token);
  if(!state.mesh.destroyed&&state.texture&&state.mesh.texture===state.texture)state.mesh.texture=state.original;
  state.texture?.destroy(true);
  if(!active.size){
    ticker?.remove(tick);
    ticker=null;
  }
}

function render(state,now) {
  const {context,base,frame,artwork}=state, {width,height}=context.canvas;
  context.clearRect(0,0,width,height);
  paintTokenEffect(context,frame,(now%FRAME_ANIMATION_DURATION)/FRAME_ANIMATION_DURATION,artwork);
  context.drawImage(base,0,0,width,height);
  state.texture?.baseTexture.update();
}

function tick() {
  const now=performance.now();
  for(const [token,state] of active) {
    if(state.mesh.destroyed||token.mesh!==state.mesh||token.document.hidden&&!game.user.isGM){
      release(token);
      continue;
    }
    if(!state.texture||!token.visible||!state.mesh.visible||!state.mesh.renderable||now-state.last<1000/24)continue;
    state.last=now;
    render(state,now);
  }
}

function route(path) {
  return /^[a-z]+:|^\//i.test(path)?path:foundry.utils.getRoute(path);
}

async function prepare(token,state,animation) {
  const {image,legacySource,frame,framing}=animation;
  const artwork=legacySource||Object.hasOwn(FRAME_SILHOUETTES,frame.shape)?await loadFrameArtwork(frame.shape):{};
  let base;
  if(legacySource){
    const original=await loadTokenImage(route(legacySource)).catch(()=>null);
    if(original){
      base=document.createElement('canvas');
      paintToken(base,original,framing,frame,0,artwork,{animation:false});
    }
  }
  base??=await loadTokenImage(route(image));
  if(active.get(token)!==state||state.mesh.destroyed||token.document.hidden&&!game.user.isGM)return;
  const surface=document.createElement('canvas');
  surface.width=base.width;
  surface.height=base.height;
  Object.assign(state,{base,context:surface.getContext('2d'),frame,artwork});
  render(state,performance.now());
  state.texture=PIXI.Texture.from(surface);
  state.mesh.texture=state.texture;
}

function sync(token) {
  const animation=animationFor(token), current=active.get(token);
  if(!animation){release(token);return;}
  const key=JSON.stringify(animation);
  if(current?.key===key&&current.mesh===token.mesh)return;
  release(token);
  if(!canvas.app?.ticker)return;
  const state={key,mesh:token.mesh,original:token.mesh.texture,last:0};
  active.set(token,state);
  if(!ticker){ticker=canvas.app.ticker;ticker.add(tick);}
  void prepare(token,state,animation).catch(error=>{
    if(active.get(token)!==state)return;
    console.warn("Adventurer's Tome | Could not animate token frame",error);
  });
}

Hooks.on('drawToken',sync);
Hooks.on('refreshToken',sync);
Hooks.on('destroyToken',release);
Hooks.on('canvasReady',()=>canvas.tokens.placeables.forEach(sync));
Hooks.on('canvasTearDown',()=>{for(const token of active.keys())release(token);});
Hooks.on('updateActor',actor=>{
  for(const token of globalThis.canvas?.tokens?.placeables||[])if(token.document.actorId===actor.id)sync(token);
});
