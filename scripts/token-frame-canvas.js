import {loadTokenImage,paintToken,paintTokenEffect,placedTokenFrameArt} from './token-art.mjs';
import {FRAME_ANIMATION_DURATION,FRAME_TRAIL_DURATION,FRAME_TRAIL_SIZE,paintFrameTrail} from './token-frame-effects.mjs';
import {loadFrameArtwork} from './token-frame-materials.mjs';
import {FRAME_SILHOUETTES} from './token-frame-shapes.mjs';

const active=new Map();
const wobbles=new Map();
const trailTextures=new Map();
const IMPACT_DURATION=540;
const WOBBLE_DURATION=560;
const TRAIL_FRAMES=14;
let ticker=null;

export function tokenFrameCollisionRadius(token,radius) {
  const state=active.get(token);
  if(!state?.texture||token.mesh!==state.mesh||state.mesh.destroyed||!state.mesh.renderable)return radius;
  return radius+Math.min(16,radius*.14*(state.frame.effectStrength/100));
}

export function reactToTokenFrameImpact(token,{power,nx,ny}) {
  const mesh=token.mesh;
  if(!mesh||mesh.destroyed||token.visible!==true||!mesh.visible||!mesh.renderable||token.document.hidden&&!game.user.isGM)return;
  const now=performance.now();
  if(mesh.position&&canvas.app?.ticker&&[power,nx,ny].every(Number.isFinite)){
    finishWobble(token);
    wobbles.set(token,{mesh,time:now,nx,ny,power});
    startTicker();
  }
  const state=active.get(token);
  if(!state?.texture||mesh!==state.mesh)return;
  state.impact={time:now,power:Math.max(power,impactPower(state,now))};
  return state.frame.effect;
}

function startTicker() {
  if(ticker)return;
  ticker=canvas.app.ticker;
  ticker.add(tick);
}

function stopTickerWhenIdle() {
  if(active.size||wobbles.size)return;
  ticker?.remove(tick);
  ticker=null;
}

function restoreWobblePose(wobble) {
  const {mesh,pose,base}=wobble;
  if(!pose||mesh.destroyed)return;
  // Leave newer positions or rotations applied by Foundry or another module in place.
  if(mesh.position.x===pose.x)mesh.position.x=base.x;
  if(mesh.position.y===pose.y)mesh.position.y=base.y;
  if(mesh.rotation===pose.rotation)mesh.rotation=base.rotation;
  wobble.pose=null;
}

function finishWobble(token) {
  const wobble=wobbles.get(token);
  if(!wobble)return;
  restoreWobblePose(wobble);
  wobbles.delete(token);
  stopTickerWhenIdle();
}

function updateWobble(token,wobble,now) {
  const {mesh,nx,ny,power}=wobble;
  const elapsed=now-wobble.time;
  const size=Math.min(token.w,token.h);
  if(elapsed>=WOBBLE_DURATION||mesh.destroyed||token.mesh!==mesh||!token.visible||!mesh.visible||
    !mesh.renderable||(token.document.hidden&&!game.user.isGM)||!Number.isFinite(size)){
    finishWobble(token);
    return;
  }
  restoreWobblePose(wobble);
  const age=elapsed/1000;
  const impulse=Math.sin(29*age)*Math.exp(-8.5*age)*(.55+.45*power);
  const base={x:mesh.position.x,y:mesh.position.y,rotation:mesh.rotation};
  mesh.position.set(base.x-nx*size*.105*impulse,base.y-ny*size*.105*impulse);
  mesh.rotation=base.rotation+(nx+ny*.28)*.16*impulse;
  wobble.base=base;
  wobble.pose={x:mesh.position.x,y:mesh.position.y,rotation:mesh.rotation};
}

function impactPower(state,now) {
  if(!state.impact)return 0;
  return state.impact.power*Math.max(0,1-(now-state.impact.time)/IMPACT_DURATION)**2;
}

function animationFor(token) {
  const {document,mesh}=token;
  if(!mesh||mesh.destroyed||document.hidden&&!game.user.isGM)return null;
  return placedTokenFrameArt(token);
}

function release(token) {
  const state=active.get(token);
  if(!state)return;
  active.delete(token);
  if(!state.mesh.destroyed&&state.texture&&state.mesh.texture===state.texture)state.mesh.texture=state.original;
  state.texture?.destroy(true);
  clearTrail(state);
  stopTickerWhenIdle();
}

function clearTrail(state) {
  if(state.trailLayer&&!state.trailLayer.destroyed)state.trailLayer.destroy({children:true});
  state.trailLayer=null;
  state.trail=[];
  state.trailOrigin=null;
}

function getTrailTextures(effect) {
  let frames=trailTextures.get(effect);
  if(!frames){
    frames=Array.from({length:TRAIL_FRAMES},(_,index)=>{
      const surface=document.createElement('canvas');
      surface.width=surface.height=FRAME_TRAIL_SIZE;
      paintFrameTrail(surface.getContext('2d'),effect,index/TRAIL_FRAMES);
      return PIXI.Texture.from(surface);
    });
    trailTextures.set(effect,frames);
  }
  return frames;
}

function drawTrail(token,state,now) {
  if(!canvas.interface||!PIXI.Container||!PIXI.Sprite)return;
  const {x,y}=token.center??state.mesh.position??{};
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
  while(state.trail.length&&(state.trail.length>32||now-state.trail[0].time>=FRAME_TRAIL_DURATION)){
    state.trail.shift().sprite?.destroy();
  }
  if(!state.trail.length&&state.trailLayer){
    state.trailLayer.destroy();
    state.trailLayer=null;
  }
  const checkVision=!game.user.isGM&&canvas.visibility?.tokenVision;
  for(const point of state.trail) {
    const visible=Math.hypot(x-point.x,y-point.y)>=size*.43&&
      (!checkVision||canvas.visibility.testVisibility(point,{tolerance:0,object:token}));
    if(point.sprite)point.sprite.visible=visible;
    if(!visible)continue;
    const frames=getTrailTextures(state.frame.effect);
    const age=(now-point.time)/FRAME_TRAIL_DURATION;
    const texture=frames[Math.floor(age*frames.length)];
    if(!point.sprite){
      if(!state.trailLayer||state.trailLayer.destroyed){
        state.trailLayer=canvas.interface.addChild(new PIXI.Container());
        state.trailLayer.eventMode='none';
        state.trailLayer.interactiveChildren=false;
      }
      point.sprite=state.trailLayer.addChild(new PIXI.Sprite(texture));
      point.sprite.anchor.set(.5,.66);
      point.sprite.position.set(point.x,point.y);
    }
    const sprite=point.sprite;
    sprite.texture=texture;
    const scale=size*(.66+.18*age)/FRAME_TRAIL_SIZE;
    const mirror=Math.round(point.x+point.y)%2===0?-1:1;
    sprite.scale.set(scale*mirror,scale);
    sprite.alpha=(1-age**4)*Math.min(1,state.frame.effectStrength/110);
  }
}

function render(state,now) {
  const {context,base,frame,artwork}=state, {width,height}=context.canvas;
  context.clearRect(0,0,width,height);
  const pulse=impactPower(state,now);
  const effectFrame=pulse>0?{...frame,effectStrength:frame.effectStrength*(1+.9*pulse)}:frame;
  paintTokenEffect(context,effectFrame,(now%FRAME_ANIMATION_DURATION)/FRAME_ANIMATION_DURATION,artwork);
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
  for(const [token,wobble] of wobbles)updateWobble(token,wobble,now);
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
  startTicker();
  void prepare(token,state,animation).catch(error=>{
    if(active.get(token)!==state)return;
    console.warn("Adventurer's Tome | Could not animate token frame",error);
  });
}

Hooks.on('drawToken',sync);
Hooks.on('refreshToken',sync);
Hooks.on('destroyToken',token=>{release(token);finishWobble(token);});
Hooks.on('canvasReady',()=>canvas.tokens.placeables.forEach(sync));
Hooks.on('canvasTearDown',()=>{
  for(const token of wobbles.keys())finishWobble(token);
  for(const token of active.keys())release(token);
  for(const frames of trailTextures.values())for(const texture of frames)texture.destroy(true);
  trailTextures.clear();
});
Hooks.on('updateActor',actor=>{
  for(const token of globalThis.canvas?.tokens?.placeables||[])if(token.document.actorId===actor.id)sync(token);
});
