import {loadTokenImage,normalizeTokenArt,paintToken,paintTokenEffect,TOKEN_ART_FLAG} from './token-art.mjs';
import {FRAME_ANIMATION_DURATION,FRAME_EFFECT_ACCENTS} from './token-frame-effects.mjs';
import {loadFrameArtwork} from './token-frame-materials.mjs';
import {FRAME_SILHOUETTES} from './token-frame-shapes.mjs';

const active=new Map();
const IMPACT_DURATION=420;
const BURST_DURATION=540;
const TRAIL_DURATION=1050;
let ticker=null;

export function tokenFrameCollisionRadius(token,radius) {
  const state=active.get(token);
  if(!state?.texture||token.mesh!==state.mesh||state.mesh.destroyed||!state.mesh.renderable)return radius;
  return radius+Math.min(16,radius*.14*(state.frame.effectStrength/100));
}

export function reactToTokenFrameImpact(token,{power,nx,ny}) {
  const state=active.get(token);
  if(!state?.texture||token.mesh!==state.mesh||state.mesh.destroyed||token.visible!==true||!state.mesh.visible||!state.mesh.renderable||token.document.hidden&&!game.user.isGM)return;
  const now=performance.now();
  state.impact={time:now,nx,ny,power:Math.max(power,impactPower(state,now))};
}

function impactPower(state,now) {
  if(!state.impact)return 0;
  return state.impact.power*Math.max(0,1-(now-state.impact.time)/IMPACT_DURATION)**2;
}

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
  clearTrail(state);
  if(!active.size){
    ticker?.remove(tick);
    ticker=null;
  }
}

function clearTrail(state) {
  if(state.trailGraphic&&!state.trailGraphic.destroyed)state.trailGraphic.destroy();
  state.trailGraphic=null;
  state.trail=[];
  state.trailOrigin=null;
}

function drawTrail(token,state,now) {
  if(!canvas.interface||!PIXI.Graphics)return;
  const {x,y}=state.mesh.position??token.center??{};
  const size=Math.min(token.w,token.h);
  if(![x,y,size].every(Number.isFinite)||size<=0)return;
  const previous=state.trailOrigin;
  const distance=previous?Math.hypot(x-previous.x,y-previous.y):0;
  const spacing=Math.max(4,size*.18);
  // Skip jumps such as teleports, and never connect movement across a hidden interval.
  if(distance>Math.max(size,canvas.dimensions?.size??0)*4)clearTrail(state);
  else if(previous&&distance>=spacing){
    const count=Math.floor(distance/spacing);
    for(let i=0;i<count;i++){
      const progress=i/count;
      state.trail.push({x:previous.x+(x-previous.x)*progress,y:previous.y+(y-previous.y)*progress,time:now});
    }
  }
  if(!state.trailOrigin||distance>=spacing)state.trailOrigin={x,y};
  state.trail=state.trail.filter(point=>now-point.time<TRAIL_DURATION).slice(-32);
  if(!state.trail.length){
    if(state.trailGraphic&&!state.trailGraphic.destroyed)state.trailGraphic.destroy();
    state.trailGraphic=null;
    return;
  }
  if(!state.trailGraphic||state.trailGraphic.destroyed){
    state.trailGraphic=canvas.interface.addChild(new PIXI.Graphics());
    state.trailGraphic.eventMode='none';
  }
  const graphic=state.trailGraphic;
  const [color]=FRAME_EFFECT_ACCENTS[state.frame.effect];
  const checkVision=!game.user.isGM&&canvas.visibility?.tokenVision;
  graphic.clear();
  for(const point of state.trail) {
    if(Math.hypot(x-point.x,y-point.y)<size*.43||checkVision&&!canvas.visibility.testVisibility(point,{tolerance:0,object:token}))continue;
    const life=1-(now-point.time)/TRAIL_DURATION;
    const alpha=life**2*Math.min(.65,state.frame.effectStrength/172);
    const radius=Math.max(2,size*.065)*(.45+.55*life);
    graphic.beginFill(color,alpha*.3).drawCircle(point.x,point.y,radius*2).endFill();
    graphic.beginFill(color,alpha).drawCircle(point.x,point.y,radius).endFill();
  }
}

function render(state,now) {
  const {context,base,frame,artwork}=state, {width,height}=context.canvas;
  context.clearRect(0,0,width,height);
  const pulse=impactPower(state,now);
  const effectFrame=pulse>0?{...frame,effectStrength:frame.effectStrength*(1+.65*pulse)}:frame;
  const age=state.impact?(now-state.impact.time)/BURST_DURATION:1;
  const impact=age<1?{...state.impact,age}:null;
  paintTokenEffect(context,effectFrame,(now%FRAME_ANIMATION_DURATION)/FRAME_ANIMATION_DURATION,artwork,impact);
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
    if(!token.visible||!state.mesh.visible||!state.mesh.renderable){
      if(state.trailOrigin)clearTrail(state);
      continue;
    }
    if(!state.texture||now-state.last<1000/24)continue;
    state.last=now;
    render(state,now);
    drawTrail(token,state,now);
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
  const state={key,mesh:token.mesh,original:token.mesh.texture,last:0,trail:[]};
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
