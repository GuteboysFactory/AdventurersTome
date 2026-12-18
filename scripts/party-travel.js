import {compactPath,pathLength,sliceTravelPath} from './travel-geometry.mjs';
import {mapPlaceKind,mapPlaceKinds,mapPlaceNameUnknown} from './map-place-labels.mjs';
import {linkedGapMap} from './gap-workspace.mjs';

const TRAVEL_MODULE = "adventurers-tome";
const TRAVEL_SETTING = "partyTravelV1";
const TRAVEL_WORLD_MAP = "partyWorldMap";
const TRAVEL_FLAG_SIZE = "partyFlagSize";
const DEFAULT_FLAG_SIZE = 120;
const TRAVEL_SCENE_FLAG = "partyLinkedScene";
const MARKER_SCENES_FLAG = "partyLinkedScenes";
const MAP_ART = "modules/adventurers-tome/assets/";
const travelApi = () => globalThis.ATTestAI.modules.get(TRAVEL_MODULE)?.api;
const travelEsc = (value) => foundry.utils.escapeHTML(String(value ?? ""));
let travelOverlay, travelFlags, travelOverlayStamp;
const travelAnimations = [];
let travelSaving = false;

function travelState() {
  const data = game.settings.get(TRAVEL_MODULE, TRAVEL_SETTING);
  return {stops: Array.isArray(data?.stops) ? data.stops : [], waypoints:Array.isArray(data?.waypoints) ? data.waypoints : [], destination: data?.destination || null,
    basicFlag:data?.basicFlag||null,basicTrail:Array.isArray(data?.basicTrail)?data.basicTrail:[],basicWaypointReached:Boolean(data?.basicWaypointReached),
    ...(data?.basicMapFlags?{basicMapFlags:data.basicMapFlags}:{})};
}

const samePin = (first, second) => Boolean(first && second && first.sceneId === second.sceneId && first.noteId === second.noteId);
const nextPin = state => state.waypoints[0] || state.destination;

function travelCanOpenScene(scene, user = game.user) {
  return Boolean(scene && (user?.isGM || scene.active || scene.isView || (scene.navigation && scene.visible)));
}

function travelIsLocation(entry) {
  return Boolean(entry && travelApi()?.getWorldProfile?.(entry)?.category === "location");
}

function travelIsWaypoint(note) {
  const flags=note?.flags?.[TRAVEL_MODULE];
  const legacyTomeNote=flags?.notePinStyle==="borderless" && note.texture?.src===MAP_ART+"map-parchment.svg";
  return Boolean(note?.entry && (travelIsLocation(note.entry) || flags?.mapWaypoint || legacyTomeNote ||
    typeof note.flags?.['realm-guard']?.mapMarkerVisible==='boolean'));
}

function travelResolveStop(stop, user = game.user) {
  const scene = game.scenes.get(stop?.sceneId);
  const note = scene?.notes.get(stop?.noteId);
  const entry = note?.entry;
  if (!entry || !user || !travelCanOpenScene(scene, user) || !travelApi()?.canView?.(entry, user)) return null;
  if (!user.isGM && (note.flags?.[TRAVEL_MODULE]?.mapMarkerVisible === false || note.flags?.["realm-guard"]?.mapMarkerVisible === false ||
      (note.page && !note.page.testUserPermission(user, "OBSERVER")))) return null;
  return {scene, note, entry};
}

function basicRouteView(state=travelState()) {
  if (!state.basicFlag && !state.basicTrail.length) {
    return {stops:state.stops,ahead:[...state.waypoints,state.destination],final:state.destination,moving:true,mapFlags:state.basicMapFlags};
  }
  const last=travelResolveStop(state.stops.at(-1));
  const flag=state.basicFlag||(last&&{x:last.note.x,y:last.note.y,sceneId:last.scene.id});
  return {mode:'free',stops:state.stops,ahead:game.user.isGM?state.waypoints:[],final:state.destination,flag,trail:state.basicTrail,mapFlags:state.basicMapFlags};
}

function basicFlagHandle(state=travelState()) {
  if (!game.user) return null;
  const last=travelResolveStop(state.stops.at(-1));
  const flag=state.basicFlag||(last&&{x:last.note.x,y:last.note.y,sceneId:last.scene.id});
  return flag?.sceneId===globalThis.canvas?.scene?.id ? {groupId:'basic-party',label:'Party',flag,basic:true,canMove:game.user.isGM,
    original:JSON.stringify(state)} : null;
}

async function moveBasicFlag(handle,points) {
  const scene=globalThis.canvas?.scene;
  const current=basicFlagHandle();
  if (!game.user?.isGM || !current || travelSaving || travelApi()?.travelPlanner?.controlled() || current.original!==handle.original || scene?.id!==handle.flag.sceneId) {
    throw Error('The party flag changed. Drag it again.');
  }
  if (!travelApi()?.travelPlanner?.canShareScene(scene.id)) throw Error('Share this map with players or use Travel Planner to move the flag on a private map.');
  if (!Array.isArray(points)||!points.length||points.length>512||points.some(point=>
    ![point?.x,point?.y].every(Number.isFinite)||!canvas.dimensions.rect.contains(point.x,point.y))) throw Error('Draw the route inside this map.');
  const path=compactPath([{x:current.flag.x,y:current.flag.y},...points.map(({x,y})=>({x,y}))],0.5);
  if(pathLength(path)<0.5)return;
  const shared=game.settings.get(TRAVEL_MODULE,TRAVEL_SETTING), sceneId=scene.id, state=travelState();
  const segment={id:foundry.utils.randomID(),sceneId,points:path};
  const past=state.basicWaypointReached?state.basicTrail.map(row=>({...row,completed:true})):state.basicTrail;
  const next={...state,basicFlag:{...path.at(-1),sceneId},basicTrail:[...past,segment],basicWaypointReached:false};
  const previousArrival={result:JSON.stringify(next),state,sceneId,kind:'movement'};
  travelSaving=true;
  try {await game.settings.set(TRAVEL_MODULE,TRAVEL_SETTING,{...shared,...next,previousArrival});}
  finally {travelSaving=false;}
}

function basicUndoLabel(sceneId, original) {
  const undo=game.settings.get(TRAVEL_MODULE,TRAVEL_SETTING)?.previousArrival;
  if (!matchesBasicUndo(undo,original) || (sceneId && (undo.sceneId||travelState().stops.at(-1)?.sceneId)!==sceneId)) return;
  return undo.kind==='route'?'Undo route change':undo.kind==='movement'?'Undo flag movement':'Undo last stop';
}

function matchesBasicUndo(undo,original) {
  if (!undo?.result) return false;
  if (undo.result===original) return true;
  const {basicWaypointReached,...legacyState}=JSON.parse(original);
  return !basicWaypointReached && undo.result===JSON.stringify(legacyState);
}

function basicUndoAction(sceneId) {
  if (!game.user?.isGM || travelApi()?.travelPlanner?.controlled()) return;
  const owner=game.user.id, worldId=game.world.id, original=JSON.stringify(travelState());
  const label=basicUndoLabel(sceneId,original);
  if (label) return {label,run:()=>travelWrite({undo:true,requireSnapshot:true},owner,worldId,original)};
}

function visibleMapMarkerName(note, viewers) {
  if (!note) return '';
  const tome=note?.flags?.[TRAVEL_MODULE]?.mapMarkerVisible;
  const realm=note?.flags?.['realm-guard']?.mapMarkerVisible;
  const text=String(note?.text??'').trim();
  if (tome===false || realm===false) return '';
  if (text&&(tome===true || realm===true)) return text;
  if (note.pageId && !note.page) return '';
  const access=note.page||note.entry;
  const limited=CONST.DOCUMENT_OWNERSHIP_LEVELS.LIMITED??1;
  const readable=viewers.length ? viewers.every(user=>access?.testUserPermission?.(user,'LIMITED')) :
    (access?.ownership?.default??0)>=limited;
  if (!readable) return '';
  if (text) return text;
  const tomeAccess=travelApi()?.getAccess?.(access);
  return tomeAccess?.visibility==='gm'||tomeAccess?.discovered===false?'':String(access?.name??'').trim();
}

const travelIsPlaceMarker=note=>travelIsWaypoint(note)||mapPlaceKind(note)!=='other';

function travelKnownMarker(pin, viewers) {
  const scene=game.scenes.get(pin?.sceneId), note=scene?.notes.get(pin?.noteId);
  if (!note || !travelCanOpenScene(scene) || ![note.x,note.y].every(Number.isFinite) ||
      note.flags?.[TRAVEL_MODULE]?.mapMarkerVisible===false || note.flags?.['realm-guard']?.mapMarkerVisible===false) return null;
  const markerName=visibleMapMarkerName(note,viewers);
  const place = travelResolveStop(pin);
  const entry=place?.entry;
  const nameOnly=markerName ? {scene,note,name:markerName,id:''} : null;
  if (!entry || !travelIsPlaceMarker(note) || (note.pageId&&!note.page)) return nameOnly;
  const result={scene,note,name:markerName||entry.name,id:entry.id};
  if (viewers.length) return viewers.every(user=>travelResolveStop(pin,user)) ? result : nameOnly;
  const access=travelApi()?.getAccess?.(entry);
  const observer=CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
  if ((entry.ownership?.default ?? 0)<observer || access?.visibility==='gm' || access?.discovered===false ||
      (note.page && (note.page.ownership?.default ?? 0)<observer)) return nameOnly;
  return result;
}

function travelMarkerContains(note, point) {
  const radius=(note.iconSize||40)/2;
  return Math.abs(note.x-point.x)<=radius && Math.abs(note.y-point.y)<=radius;
}

function nearestTravelMarkerAtPoint(markers, point) {
  let nearest=null, distance=Infinity;
  for (const marker of markers) {
    const {note}=marker;
    if (!travelMarkerContains(note,point)) continue;
    const squared=(note.x-point.x)**2+(note.y-point.y)**2;
    if (squared<distance) { nearest=marker; distance=squared; }
  }
  return nearest;
}

function primaryTravelScene() {
  const id=game.settings.get(TRAVEL_MODULE,TRAVEL_WORLD_MAP);
  return typeof id==='string'?id:'';
}

function travelRoutePosition(route) {
  const flag=route.mode==='free'?route.flag:route.cursor;
  if (flag) return flag;
  const current=route.mode!=='free'&&travelResolveStop(route.stops.at(-1));
  if (current) return {sceneId:current.scene.id,x:current.note.x,y:current.note.y};
}

function retainedTravelPosition(route, sceneId) {
  if (!sceneId || route.completed) return null;
  const stored=route.mapFlags?.[sceneId];
  if (stored?.sceneId===sceneId) return stored;
  const stop=travelResolveStop(route.stops.findLast(pin=>pin?.sceneId===sceneId));
  return stop?{sceneId,x:stop.note.x,y:stop.note.y}:null;
}

function travelPartyPosition() {
  const routes = travelApi()?.travelPlanner?.routes();
  const live=(routes??[basicRouteView()]).filter(route=>!route.completed);
  const automatic=(!game.user.isGM&&live.find(item=>item.driverId===game.user.id))||live[0];
  const primary=primaryTravelScene();
  const active=primary&&live.find(route=>travelRoutePosition(route)?.sceneId===primary);
  const route=primary?active||live.find(route=>retainedTravelPosition(route,primary)):automatic;
  const retained=Boolean(primary&&!active&&route);
  const flag=route&&(retained?retainedTravelPosition(route,primary):travelRoutePosition(route));
  const free=route?.mode==='free';
  const scene=game.scenes.get(flag?.sceneId);
  const point=flag&&{x:flag.x,y:flag.y};
  const canFocus=Boolean(point&&travelCanOpenScene(scene)&&[point.x,point.y].every(Number.isFinite));
  const configured=Boolean(primary||flag||route?.stops.length);
  if (!canFocus) return {configured,name:'',id:'',description:'',canFocus};

  const viewers=game.user.isGM?game.users.contents.filter(user=>!user.isGM):[game.user];
  const known=pin=>travelKnownMarker(pin,viewers);
  const markers=Array.from(scene.notes?.values()||[], note=>known({sceneId:scene.id,noteId:note.id})).filter(Boolean);
  let at=nearestTravelMarkerAtPoint(markers,point);
  if (!at&&game.user.isGM) {
    // A GM can see where the flag really is even before the pin is shared.
    const local=Array.from(scene.notes?.values()||[],note=>{
      if (!travelIsPlaceMarker(note)||!travelMarkerContains(note,point)||(note.pageId&&!note.page&&!note.text)) return null;
      const name=String(note.text||note.page?.name||note.entry?.name||'').trim();
      return name?{scene,note,name,id:note.entry?.id||''}:null;
    }).filter(Boolean);
    at=nearestTravelMarkerAtPoint(local,point);
  }
  const anonymous=at&&mapPlaceNameUnknown(at.note,at.name);
  const name=anonymous?mapPlaceKinds[mapPlaceKind(at.note)].anonymous:at?.name||'';
  const status=at?(anonymous?`At an ${name.toLowerCase()}`:`At ${name}`):retained?'Last position on the world map':'On the road';
  return {configured,name,id:anonymous?'':at?.id||'',description:status,status,canFocus,scene,point,free};
}

function travelLocationInfo() {
  const {configured,name,id,description,status,canFocus}=travelPartyPosition();
  return {configured,name,id,description,status,canFocus};
}

async function focusPartyLocation() {
  const position=travelPartyPosition();
  if (!position?.canFocus) throw Error('The party position is unavailable.');
  if (globalThis.canvas?.scene?.id!==position.scene.id || !canvas.ready) await position.scene.view();
  const latest=travelPartyPosition();
  if (!latest.canFocus || !globalThis.canvas?.ready || canvas.scene?.id!==latest.scene.id) throw Error('The party map could not be opened.');
  if (!latest.free && !game.user.isGM && canvas.scene.tokenVision && !canvas.visibility?.testVisibility(latest.point,{tolerance:0})) {
    throw Error('The party position is outside your map vision.');
  }
  const app=travelApi()?.app?.();
  if (app?.rendered) await app.minimize?.();
  await canvas.animatePan(latest.point);
}

function travelClearOverlay() {
  for (const {ticker,tick} of travelAnimations.splice(0)) ticker.remove(tick);
  if (travelOverlay && !travelOverlay.destroyed) travelOverlay.destroy({children:true});
  if (travelFlags && !travelFlags.destroyed) travelFlags.destroy();
  travelOverlay = null;
  travelFlags = null;
  travelOverlayStamp = null;
}

function visibleMapPin(stop) {
  if (stop?.sceneId !== canvas.scene.id) return null;
  const note = travelResolveStop(stop)?.note;
  if (!Number.isFinite(note?.x) || !Number.isFinite(note?.y)) return null;
  if (!game.user.isGM && canvas.scene.tokenVision &&
      !canvas.visibility?.testVisibility({x:note.x, y:note.y}, {tolerance:0})) return null;
  return note;
}

function strokePath(graphic,points) {
  if (!points.length) return;
  graphic.moveTo(points[0].x,points[0].y);
  for (const point of points.slice(1)) graphic.lineTo(point.x,point.y);
}

function drawDashes(graphic,points,width,color,opacity) {
  const total = pathLength(points);
  graphic.lineStyle(width,color,opacity);
  for (let start=0;start<total;start+=21) strokePath(graphic,sliceTravelPath(points,start,Math.min(start+13,total)));
}

function drawPartyFootsteps(graphic,points,color=0x5b5348,opacity=.8) {
  const total=pathLength(points);
  const scale=travelFlagScale();
  const spacing=Math.max(16*scale,total/1200);
  let next=spacing*.45;
  let step=0;
  for(let index=1;index<points.length;index++){
    const from=points[index-1],to=points[index];
    const distance=Math.hypot(to.x-from.x,to.y-from.y);
    if(!distance)continue;
    const dx=(to.x-from.x)/distance,dy=(to.y-from.y)/distance;
    for(;next<distance;next+=spacing){
      const side=step++%2?1:-1;
      const x=from.x+dx*next-dy*5*scale*side;
      const y=from.y+dy*next+dx*5*scale*side;
      graphic.lineStyle(.65*scale,0xe8dbc0,opacity*.7).beginFill(color,opacity);
      for(const [offset,length,width] of [[2.3,3.8,2.2],[-3.1,1.8,1.65]]){
        const shape=[];
        for(let i=0;i<8;i++){
          const angle=i*Math.PI/4;
          const along=(offset+Math.cos(angle)*length)*scale;
          const across=Math.sin(angle)*width*scale;
          shape.push(x+dx*along-dy*across,y+dy*along+dx*across);
        }
        graphic.drawPolygon(shape);
      }
      graphic.endFill();
    }
    next-=distance;
  }
}

function animateDash(graphic,points) {
  const total=pathLength(points);
  if (total<1) return;
  const pulse=graphic.addChild(new PIXI.Graphics());
  const count=Math.ceil(total/21);
  const paint=index=>{
    pulse.clear();
    pulse.lineStyle(5,0x86e78e,1);
    strokePath(pulse,sliceTravelPath(points,index*21,Math.min(index*21+13,total)));
  };
  let index=0,elapsed=0;
  paint(index);
  const ticker = canvas.app?.ticker;
  if (!ticker || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const interval=Math.max(55,Math.min(175,7200/count));
  const tick=()=>{
    elapsed+=ticker.deltaMS;
    const next=Math.floor(elapsed/interval)%count;
    if(next!==index){index=next;paint(index);}
  };
  travelAnimations.push({ticker,tick});
  ticker.add(tick);
}

function pulseGoal(graphic, point, radius) {
  graphic.lineStyle(2,0x969b98,0.82).drawCircle(point.x,point.y,radius);
  const green=graphic.addChild(new PIXI.Graphics()), red=graphic.addChild(new PIXI.Graphics());
  green.lineStyle(5,0x68bb7d,0.55).drawCircle(point.x,point.y,radius+2);
  red.lineStyle(3,0xb6736f,0.50).drawCircle(point.x,point.y,Math.max(2,radius-2));
  const paint=phase=>{green.alpha=0.16+0.7*phase;red.alpha=0.14+0.36*(1-phase);};
  paint(0.55);
  const ticker=canvas.app?.ticker;
  if (!ticker||globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  let elapsed=0;
  const tick=()=>{elapsed=(elapsed+ticker.deltaMS)%4800;paint((1+Math.sin(elapsed/4800*2*Math.PI))/2);};
  travelAnimations.push({ticker,tick});
  ticker.add(tick);
}

function travelFlagScale() {
  const percent=game.settings.get(TRAVEL_MODULE,TRAVEL_FLAG_SIZE);
  return (typeof percent==='number'&&percent>=80&&percent<=200?percent:DEFAULT_FLAG_SIZE)/100;
}

function drawFlag(graphic, point, color=0x21734b, overlap=0, scale=travelFlagScale()) {
  const {x,y} = point;
  const lean = overlap===0 ? 0 : (overlap%2 ? 1 : -1) * Math.ceil(overlap/2) * 10 * scale;
  const pole = x+lean, top = y-36*scale, fly = overlap%2 ? -1 : 1;
  const banner=(points)=>points.map(([dx,dy])=>({x:pole+fly*dx*scale,y:top+dy*scale}));
  graphic.lineStyle(5*scale,0x212522,1).moveTo(x,y).lineTo(pole,top);
  graphic.lineStyle(2*scale,0xf1dbad,1).moveTo(x,y).lineTo(pole,top);
  graphic.lineStyle(3*scale,0x212522,1).beginFill(color,1);
  strokePath(graphic,banner([[0,2],[9,3],[18,6],[29,3],[22,12],[29,21],[18,19],[9,17],[0,19]]));
  graphic.closePath();
  graphic.endFill();
  graphic.lineStyle(1.5*scale,0xe9ba61,1);
  strokePath(graphic,banner([[0,3],[9,4],[18,7],[27,5],[21,12],[27,20],[18,18],[9,16],[0,18]]));
}

function flagForeground() {
  // A stage child keeps the flag in map coordinates while drawing above Foundry's rendered canvas groups.
  return canvas.stage?.sortableChildren ? canvas.stage : canvas.interface;
}

function createFlagGraphic({preview=false}={}) {
  const graphic = new PIXI.Graphics();
  graphic.eventMode = 'none';
  graphic.zIndex = Number.MAX_SAFE_INTEGER - (preview ? 0 : 1);
  return flagForeground().addChild(graphic);
}

function travelDraw() {
  if (!travelApi()?.canView || !globalThis.canvas?.ready || !canvas.scene || !canvas.interface || !globalThis.PIXI?.Graphics) return;
  const basic = travelState();
  const planner = travelApi().travelPlanner;
  const groups = planner?.routes() ?? [basicRouteView(basic)];
  const markColors=planner?.routeMarkColors?.()||{};
  const paths = groups.map(group=>({points:group.stops.map(visibleMapPin),ahead:group.ahead.map(visibleMapPin),
    final:group.mode==='free'?(group.final?.sceneId===canvas.scene.id?travelResolveStop(group.final)?.note:null)||
      (group.goalPoint?.sceneId===canvas.scene.id?group.goalPoint:null):visibleMapPin(group.final),
    flag:group.flag?.sceneId===canvas.scene.id?group.flag:null,goalArea:group.goalArea?.sceneId===canvas.scene.id?group.goalArea:null,mode:group.mode,
    cursor:group.cursor?.sceneId===canvas.scene.id?group.cursor:null,leg:group.leg?.sceneId===canvas.scene.id?group.leg:null,
    retained:travelRoutePosition(group)?.sceneId!==canvas.scene.id?retainedTravelPosition(group,canvas.scene.id):null,
    trail:(group.trail||[]).filter(row=>row.sceneId===canvas.scene.id&&(group.mode==='free'||visibleMapPin(row.from)&&(!row.to||visibleMapPin(row.to))))
      .map(row=>({...row,markColor:(group.completed||row.completed)?markColors[`leg:${row.id}`]:undefined})),
    completed:group.completed,moving:group.moving,breaks:group.breaks||[],markColor:markColors[group.markKey]}));
  const showPath = game.user.isGM || !canvas.scene.tokenVision;
  const pinStamp = note => note && [note.id,note.x,note.y,note.iconSize];
  const flagScale=travelFlagScale();
  const stamp = JSON.stringify([canvas.scene.id,showPath,flagScale,paths.map(({points,ahead,final,cursor,leg,trail,completed,moving,breaks,mode,flag,goalArea,markColor,retained})=>
    [points.map(pinStamp),ahead.map(pinStamp),pinStamp(final),cursor,leg,trail.map(row=>[row.id,row.completed,row.markColor]),completed,moving,breaks,mode,flag,goalArea,markColor,retained])]);
  if (stamp===travelOverlayStamp && travelOverlay?.parent===canvas.interface && !travelOverlay.destroyed &&
      (!travelFlags || (travelFlags.parent===flagForeground() && !travelFlags.destroyed))) return;
  travelClearOverlay();
  travelOverlayStamp = stamp;
  if (!paths.some(({points,ahead,trail,flag,goalArea,final,retained})=>points.some(Boolean)||ahead.some(Boolean)||trail.length||flag||goalArea||final||retained)) return;

  const graphic = new PIXI.Graphics();
  graphic.eventMode = "none";
  travelOverlay = canvas.interface.addChild(graphic);
  const colors = [0x21734b,0x565991,0x9f543e,0x34748d];
  const drawOrder = [...paths.keys()].sort((a,b)=>Number(Boolean(paths[b].completed))-Number(Boolean(paths[a].completed)));
  for (const index of drawOrder) {
    const {points,ahead,final,cursor,leg,trail,completed,moving,breaks,mode,flag,goalArea,markColor,retained} = paths[index];
    const color = colors[index % colors.length];
    const last = points.at(-1), local=cursor||last||retained;
    const current=mode==='free'?flag||retained:!showPath&&!canvas.visibility?.testVisibility(local||{x:0,y:0},{tolerance:0}) ? null : local;
    const confirmedOpacity=markColor?0.75:completed?0.46:0.95;
    if(mode==='free') {
      for (const segment of trail) {
        const past=completed||segment.completed;
        const highlight=markColor??segment.markColor;
        drawPartyFootsteps(graphic,segment.points,highlight??0x5b5348,highlight?0.85:past?0.48:0.88);
      }
      if (game.user.isGM) {
        if (leg) drawDashes(graphic,leg.points,2,0xb8b8ad,0.74);
        const guide=[leg?.points.at(-1)||(retained?null:current),...(leg?ahead.slice(1):ahead),final];
        for (let i=1;i<guide.length;i++) {
          if (guide[i-1]&&guide[i]) drawDashes(graphic,[guide[i-1],guide[i]],2,0xb8b8ad,0.74);
        }
        for (const waypoint of ahead) {
          if (waypoint) graphic.lineStyle(2,0xb8b8ad,0.85).drawCircle(waypoint.x,waypoint.y,(waypoint.iconSize||40)/2+5);
        }
      }
      if (goalArea && Number.isFinite(goalArea.radius)) pulseGoal(graphic,goalArea,goalArea.radius);
      if (final) pulseGoal(graphic,final,(final.iconSize||40)/2+9);
    } else if(showPath){
      for(const [row,to] of points.slice(1).entries()){
        const from=points[row];
        if(from&&to&&!breaks.includes(row+1)&&!trail.some(leg=>leg.from?.noteId===from.id&&leg.to?.noteId===to.id)) drawPartyFootsteps(graphic,[from,to],markColor,confirmedOpacity);
      }
      for(const segment of trail) drawPartyFootsteps(graphic,segment.points,markColor??segment.markColor,segment.markColor?0.75:confirmedOpacity);
      const first=ahead[0];
      let known=current&&!retained&&first ? leg ? sliceTravelPath(leg.points,leg.distance||0,pathLength(leg.points)) : [current,first] : [];
      if(known.length){
        const gap=ahead.indexOf(null);
        known.push(...ahead.slice(1,gap<0?ahead.length:gap));
        drawDashes(graphic,known,3,0xadadad,0.9);
        if(moving) animateDash(graphic,known);
      }
      for(let i=1;i<ahead.length;i++){
        if(ahead[i-1]&&ahead[i]&&(!known.length||ahead.slice(0,i).includes(null))) drawDashes(graphic,[ahead[i-1],ahead[i]],3,0xadadad,0.9);
      }
    }
    if (completed) for (const point of points) {
      if (point) graphic.lineStyle(2,0x9b9b9b,0.5).drawCircle(point.x,point.y,(point.iconSize||40)/2+3);
    }
    if (final && mode!=='free') graphic.lineStyle(2,0xbdbdbd,0.9).drawCircle(final.x,final.y,(final.iconSize||40)/2+6);
    if (current && !completed) {
      const overlap = paths.slice(0,index).filter(path=>{
        const point=path.flag||path.cursor||path.points.at(-1)||path.retained;
        return !path.completed&&point?.x===current.x&&point?.y===current.y;
      }).length;
      travelFlags ??= createFlagGraphic();
      drawFlag(travelFlags,current,color,overlap,flagScale);
    }
  }
}

async function travelWrite(result, owner, worldId, original) {
  if (!game.user?.isGM || game.user.id !== owner || game.world.id !== worldId) return;
  const state = travelState();
  if (travelSaving || JSON.stringify(state) !== original) throw Error("Party travel changed while this dialog was open. Open it again.");
  const planner = travelApi()?.travelPlanner;
  if (planner?.controlled()) {
    if (result.requireSnapshot) throw Error("The travel plan changed. Open the map menu again.");
    return planner.handleBasic(result);
  }
  if (result.archive) {
    if (!planner?.archiveBasic) throw Error("Travel history is unavailable.");
    return planner.archiveBasic(state);
  }
  const next = {...state};
  const last = state.stops.at(-1);
  const shared = game.settings.get(TRAVEL_MODULE, TRAVEL_SETTING);
  let previousArrival = null;
  if (result.undo) {
    if (matchesBasicUndo(shared.previousArrival,original)) {
      delete next.basicMapFlags;
      Object.assign(next,{basicWaypointReached:false},shared.previousArrival.state);
    }
    else if (result.requireSnapshot) throw Error("There is no travel change to undo.");
    else next.stops = state.stops.slice(0, -1);
  }
  else if (result.cancelDestination) next.destination = null;
  else {
    const pin = result.arrive ? nextPin(state) : {sceneId:result.sceneId, noteId:result.noteId};
    const target=travelResolveStop(pin);
    if (!travelIsWaypoint(target?.note)) throw Error("That location pin is no longer available.");
    if (result.setDestination) {
      if (samePin(last, pin)) throw Error("The party is already at that location pin.");
      next.destination = pin;
      next.waypoints = state.waypoints.filter(waypoint=>!samePin(waypoint,pin));
    } else if (result.addWaypoint) {
      if (!samePin(last,pin) && !samePin(state.destination,pin) && !state.waypoints.some(waypoint=>samePin(waypoint,pin))) {
        next.waypoints = [...state.waypoints,pin];
      }
    } else {
      if (!samePin(last, pin)) next.stops = [...state.stops, pin];
      if (state.basicFlag && state.basicFlag.sceneId!==pin.sceneId) {
        next.basicMapFlags={...state.basicMapFlags,[state.basicFlag.sceneId]:state.basicFlag};
      }
      next.basicFlag = planner?.canShareScene?.(target.scene.id) ? {x:target.note.x,y:target.note.y,sceneId:target.scene.id} : null;
      if (state.basicWaypointReached && !samePin(last,pin)) {
        next.basicTrail=state.basicTrail.map(row=>({...row,completed:true}));
        next.basicWaypointReached=false;
      }
      if (samePin(state.waypoints[0],pin)) {
        next.waypoints = state.waypoints.slice(1);
        next.basicWaypointReached=true;
      }
      else if (!state.waypoints.length && samePin(state.destination,pin)) next.destination = null;
    }
  }
  if (JSON.stringify(next) === original) return;
  if (!result.undo) {
    const route=result.setDestination||result.addWaypoint||result.cancelDestination;
    previousArrival={result:JSON.stringify(next),state,kind:route?'route':'stop',
      sceneId:result.sceneId||(result.cancelDestination?state.destination:next.stops.at(-1))?.sceneId};
  }
  travelSaving = true;
  try { await game.settings.set(TRAVEL_MODULE, TRAVEL_SETTING, {...shared,...next,basicMapFlags:next.basicMapFlags??null,previousArrival}); }
  finally { travelSaving = false; }
  if(previousArrival?.kind==='stop')offerMarkerScenes(next.stops.at(-1));
}

async function choosePrimaryTravelMap() {
  if (!game.user.isGM) return;
  const owner=game.user.id, world=game.world.id, previous=primaryTravelScene();
  const options=game.scenes.contents.map(scene=>`<option value="${travelEsc(scene.id)}" ${scene.id===previous?'selected':''}>${travelEsc(scene.name)}</option>`).join('');
  const selection=await foundry.applications.api.DialogV2.prompt({
    window:{title:'Primary world map'},rejectClose:false,
    content:`<label>Map used by Party Location<select name="primaryWorldMap"><option value="">Automatic · current party flag</option>${options}</select></label><p>Home follows the flag on this scene. Give players access to the scene so they can open it from Home.</p>`,
    ok:{label:'Save world map',callback:(_event,button)=>button.form.elements.primaryWorldMap.value}
  });
  if (typeof selection!=='string'||!game.user.isGM||game.user.id!==owner||game.world.id!==world||primaryTravelScene()!==previous) return;
  if (selection&&!game.scenes.has(selection)) throw Error('This scene is no longer available.');
  if (selection!==previous) await game.settings.set(TRAVEL_MODULE,TRAVEL_WORLD_MAP,selection);
}

async function editTravelFlagSize() {
  if (!game.user.isGM) return;
  const owner=game.user.id,world=game.world.id,previous=travelFlagScale();
  const size=await foundry.applications.api.DialogV2.prompt({
    window:{title:'Party flag size'},rejectClose:false,
    content:`<label>Flag size (%)<input type="number" name="flagSize" value="${Math.round(previous*100)}" min="80" max="200" step="1" required></label>`,
    ok:{label:'Save flag size',callback:(_event,button)=>button.form.elements.flagSize.valueAsNumber}
  });
  if (!game.user.isGM||game.user.id!==owner||game.world.id!==world||travelFlagScale()!==previous) return;
  if (Number.isInteger(size)&&size>=80&&size<=200&&size!==Math.round(previous*100)) await game.settings.set(TRAVEL_MODULE,TRAVEL_FLAG_SIZE,size);
}

async function travelOpen(entryId, {positionOnly=false}={}) {
  if(positionOnly&&!game.user?.isGM)throw Error("Only a GM can change the party position.");
  const owner = game.user.id, worldId = game.world.id;
  const state = travelState();
  const {stops, destination, waypoints} = state, last = stops.at(-1);
  const history = stops.map(stop => travelResolveStop(stop)).filter(Boolean);
  const current = travelResolveStop(last);
  const planner = travelApi()?.travelPlanner;
  const route = planner?.controlled() ? planner.routes()?.[0] : null;
  const target = travelResolveStop(route ? route.ahead[0] : nextPin(state));
  const final = travelResolveStop(route ? route.final : destination);
  const canEdit = game.user.isGM;
  const places = canEdit ? game.scenes.contents.flatMap(scene => scene.notes.contents
    .filter(note => (!entryId || note.entryId === entryId) && travelIsWaypoint(note))
    .map(note => ({sceneId:scene.id, noteId:note.id, label:`${note.entry.name} · ${scene.name} (${note.x}, ${note.y})`}))
  ).sort((a,b) => a.label.localeCompare(b.label)) : [];

  const options = places.map(({sceneId, noteId, label}, index) => {
    const selected = last?.sceneId === sceneId && last?.noteId === noteId;
    return `<option value="${index}" ${selected ? "selected" : ""}>${travelEsc(label)}</option>`;
  }).join("");
  const locationPicker=places.length
    ? `<label>Location pin<select name="partyTravelPin">${options}</select></label>`
    : canEdit ? "<p>Place a location pin on a scene before changing the party position.</p>" : "";
  const moveButton={action:"move", label:"Set party position", callback:(_event,_button,dialog)=>{
    const place=places[Number(dialog.element.querySelector('[name="partyTravelPin"]').value)];
    return place ? {sceneId:place.sceneId,noteId:place.noteId} : null;
  }};
  const closeButton={action:"close",label:"Close",callback:()=>null};
  if(positionOnly){
    const result=await foundry.applications.api.DialogV2.wait({
      window:{title:"Change party location"},position:{width:550},rejectClose:false,
      buttons:[closeButton,{action:'primary-map',label:'Primary world map…',callback:()=>({primaryMap:true})},...(places.length?[moveButton]:[])],
      content:locationPicker
    });
    if(result?.primaryMap) return choosePrimaryTravelMap();
    if(result)await travelWrite(result,owner,worldId,JSON.stringify(state));
    return;
  }
  const historyList = history.length ? `<ol>${history.map(({scene,entry}) => `<li>${travelEsc(entry.name)} · ${travelEsc(scene.name)}</li>`).join("")}</ol>` : "<p>No visible stops yet.</p>";
  const buttons = [closeButton];
  if (canEdit && travelApi()?.travelPlanner) buttons.push({action:"planner",label:"Travel Planner…",callback:()=>({planner:true})});
  if (planner?.history().length) buttons.push({action:"history",label:"Journey history…",callback:()=>({history:true})});
  if (current) buttons.push({action:"view", label:"Open map for me", callback:()=>({view:true})});
  const undo=canEdit&&(planner?.routeUndoAction?.()||basicUndoAction());
  if (undo) buttons.push({action:"undo",label:undo.label,callback:()=>({undo:true})});
  if (canEdit && target) buttons.push({action:"arrive", label:"Mark as arrived", callback:()=>({arrive:true})});
  if (canEdit && final) buttons.push({action:"cancel-destination", label:"Clear final destination", callback:()=>({cancelDestination:true})});
  if (canEdit && !planner?.controlled() && !waypoints.length && !destination && (stops.length>1||state.basicTrail.length)) buttons.push({action:"archive",label:"Finish journey",callback:()=>({archive:true})});
  if (places.length) buttons.push(moveButton);
  const result = await foundry.applications.api.DialogV2.wait({
    window:{title:"Party Travel", resizable:true}, position:{width:570}, rejectClose:false, buttons,
    content:`<p>Current Location · <strong>${travelEsc(current?.entry.name || "Unmarked")}</strong></p>${locationPicker}
      ${target ? `<p>Next waypoint · <strong>${travelEsc(target.entry.name)}</strong></p>` : ""}
      ${final ? `<p>Final destination · <strong>${travelEsc(final.entry.name)}</strong></p>` : ""}
      <h3>Travelled route</h3>${historyList}`
  });
  if (result?.planner) return travelApi().travelPlanner.open();
  if (result?.history) return planner.openHistory();
  if (result?.undo) return undo?.run();
  if (result?.view && current && travelCanOpenScene(game.scenes.get(current.scene.id))) return current.scene.view();
  if (result) await travelWrite(result, owner, worldId, JSON.stringify(state));
}

function markerScene(point, owner) {
  if (!game.user?.isGM || game.user.id !== owner) throw Error("Only a GM can place map markers.");
  const scene = canvas?.scene;
  if (!canvas?.ready || scene?.id !== point.sceneId || !canvas.dimensions?.rect?.contains(point.x, point.y)) {
    throw Error("Choose a point inside the current scene.");
  }
  return scene;
}

async function placeMapMarker(point, action) {
  const owner = game.user.id;
  const scene = markerScene(point, owner);
  const original = JSON.stringify(travelState());
  const worldId = game.world.id;
  const locations = game.journal.contents.filter(travelIsLocation).sort((a, b) => a.name.localeCompare(b.name));
  const result = await foundry.applications.api.DialogV2.prompt({
    window: {title: action==='setDestination' ? "Set final destination" : action==='addWaypoint' ? "Add waypoint" : "Place map marker"}, rejectClose: false,
    content: `<label>Place<select name="entryId"><option value="">New place</option>${locations.map(entry =>
      `<option value="${travelEsc(entry.id)}">${travelEsc(entry.name)}</option>`).join("")}</select></label>
      <div data-new-place><label>New place name<input name="placeName" maxlength="100" required></label>
      <label><input type="checkbox" name="sharePlace"> Show new place to players</label></div>
      <label>Map pin appearance<select name="pinStyle"><option value="borderless">Borderless</option><option value="standard">Foundry background</option><option value="inherit">World default</option></select></label>`,
    render: (_event, dialog) => {
      const entry = dialog.element.querySelector('[name="entryId"]');
      const name = dialog.element.querySelector('[name="placeName"]');
      const newPlace = dialog.element.querySelector('[data-new-place]');
      entry.addEventListener("change", () => {
        newPlace.hidden = name.disabled = Boolean(entry.value);
      });
    },
    ok: {label: action==='setDestination' ? "Set final destination" : action==='addWaypoint' ? "Add waypoint" : "Place marker here", callback: (_event, button) => {
      const fields = button.form.elements;
      return {entryId: fields.entryId.value, name: fields.placeName.value.trim(), pinStyle: fields.pinStyle.value, sharePlace: fields.sharePlace.checked};
    }}
  });
  if (!result) return;
  markerScene(point, owner);
  let entry = game.journal.get(result.entryId);
  if (result.entryId && !travelIsLocation(entry)) throw Error("That World location is no longer available.");
  let createdEntry;
  let note;
  try {
    if (!entry) {
      if (!result.name) throw Error("Enter a name for the new place.");
      const {NONE, OBSERVER} = CONST.DOCUMENT_OWNERSHIP_LEVELS;
      createdEntry = entry = await JournalEntry.create({name: result.name, ownership: {default: result.sharePlace ? OBSERVER : NONE},
        flags: {[TRAVEL_MODULE]: {type: "world", worldProfile: {category: "location"}}}});
      if (!createdEntry) return;
    }
    markerScene(point, owner);
    [note] = await scene.createEmbeddedDocuments("Note", [{entryId: entry.id, x: Math.round(point.x), y: Math.round(point.y), texture:{src:MAP_ART+"map-location.svg"},
      flags: {[TRAVEL_MODULE]: {notePinStyle: result.pinStyle,mapWaypoint:true}}}]);
    if (!note) throw Error("Foundry did not create the map marker.");
  } catch (error) {
    if (createdEntry) await createdEntry.delete();
    throw error;
  }
  if (canvas.scene?.id === scene.id) canvas.notes?.activate?.();
  if (action) {
    try { await travelWrite({sceneId: scene.id, noteId: note.id, [action]:true}, owner, worldId, original); }
    catch (error) { throw Error(`Marker placed. Route was not updated. ${error.message}`); }
  }
}

async function placeMapNote(point) {
  const owner = game.user.id;
  const scene = markerScene(point, owner);
  const result = await foundry.applications.api.DialogV2.prompt({
    window: {title:"Place note"}, rejectClose: false,
    content: `<label>Title<input name="noteTitle" maxlength="100" required></label>
      <label>GM note<textarea name="noteText" rows="6"></textarea></label>`,
    ok: {label:"Place note here", callback: (_event, button) => {
      const fields = button.form.elements;
      return {name:fields.noteTitle.value.trim(), text:fields.noteText.value};
    }}
  });
  if (!result) return;
  if (!result.name) throw Error("Enter a title for the note.");
  markerScene(point, owner);
  const ownership = {default:CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE};
  const content = `<p>${travelEsc(result.text).replace(/\r?\n/g, "<br>")}</p>`;
  const page = {name:result.name, type:"text", ownership, text:{format:1, content}};
  const journal = await JournalEntry.create({name:result.name, ownership, pages:[page]});
  if (!journal) return;
  try {
    markerScene(point, owner);
    const [note] = await scene.createEmbeddedDocuments("Note", [{entryId:journal.id, x:Math.round(point.x), y:Math.round(point.y),
      texture:{src:MAP_ART+"map-parchment.svg"}, flags:{[TRAVEL_MODULE]:{notePinStyle:"borderless",mapWaypoint:true}}}]);
    if (!note) throw Error("Foundry did not create the map note.");
  } catch (error) {
    await journal.delete();
    throw error;
  }
  if (canvas.scene?.id === scene.id) canvas.notes?.activate?.();
}

function mapActions(point, noteId) {
  if (!game.user?.isGM) return [];
  const tools = travelApi()?.mapPointTools;
  const editor = travelApi()?.travelMapEditor;
  const planner = travelApi()?.travelPlanner;
  const draw = editor && planner?.routeHandles().length ? [{label:'Draw route from flag…',run:editor.armDraw}] : [];
  const undo=planner?.routeUndoAction?.(point.sceneId)||basicUndoAction(point.sceneId);
  const records=planner?.routeRecordsAction?.(point.sceneId);
  if (!noteId) return [
    {label:"Place Note…", run:() => placeMapNote(point)},
    {label:"Place Marker…", run:() => placeMapMarker(point)},
    {label:"Add Waypoint…", run:() => placeMapMarker(point, "addWaypoint")},
    {label:"Set Final Destination…", run:() => placeMapMarker(point, "setDestination")},
    ...(tools?.actions(point) || []),...draw,...[undo,records].filter(Boolean),
    {label:'Primary world map…',run:choosePrimaryTravelMap},{label:'Party flag size…',run:editTravelFlagSize}
  ];
  const scene = markerScene(point, game.user.id);
  const note = scene.notes.get(noteId);
  if (!note) return [];
  const markerActions = tools?.actions(point,note) || [];
  if (!travelIsWaypoint(note)) return [...markerActions,...mapSceneActions(point,note)];
  const pin = {sceneId:scene.id, noteId};
  const state = travelState();
  const owner = game.user.id, worldId = game.world.id, original = JSON.stringify(state);
  const write = result => {
    markerScene(point, owner);
    return travelWrite(result, owner, worldId, original);
  };
  const actions = [{label:"Attach Note…", run:async () => {
    markerScene(point, owner);
    if (scene.notes.get(noteId) !== note) throw Error("That location pin changed. Right-click it again.");
    await travelApi().privateVaultUI.open(note.entry, {write:true});
  }},...markerActions,...mapSceneActions(point,note),...draw,...[undo,records].filter(Boolean)];
  if (planner?.history(pin).length) actions.push({label:"Travel history…",run:()=>planner.openHistory(pin)});
  if (planner?.active()) return [...planner.mapActions(pin),...actions];
  if (samePin(pin,nextPin(state))) actions.unshift({label:"Mark as arrived",run:()=>write({arrive:true})});
  if (samePin(pin,state.destination)) actions.push({label:"Clear final destination",run:()=>write({cancelDestination:true})});
  else if (!samePin(pin,state.stops.at(-1))) actions.unshift(
    {label:"Set final destination",run:()=>write({...pin,setDestination:true})},
    {label:"Add waypoint",run:()=>write({...pin,addWaypoint:true})});
  if (!samePin(pin,state.stops.at(-1))) actions.unshift({label:"Set party position",run:()=>write(pin)});
  return actions;
}

function markerSceneIds(note) {
  const saved=note?.getFlag?.(TRAVEL_MODULE,MARKER_SCENES_FLAG);
  const legacy=note?.getFlag?.(TRAVEL_MODULE,TRAVEL_SCENE_FLAG);
  return [...new Set((Array.isArray(saved)?saved:[legacy]).filter(id=>typeof id==='string'&&id))];
}

function mapLinkedScenes(pin) {
  if(!game.user?.isGM||!pin)return [];
  const note=game.scenes.get(pin.sceneId)?.notes.get(pin.noteId);
  return markerSceneIds(note).map(id=>game.scenes.get(id)).filter(Boolean);
}

async function manageMarkerScenes(pin) {
  if(!game.user.isGM)return;
  const note=game.scenes.get(pin.sceneId)?.notes.get(pin.noteId);
  if(!note)return;
  const owner=game.user.id,world=game.world.id,original=markerSceneIds(note);
  const scenes=[...game.scenes.contents].sort((a,b)=>a.name.localeCompare(b.name));
  const result=await foundry.applications.api.DialogV2.prompt({
    window:{title:`Link scenes · ${note.label||note.entry?.name||'Map marker'}`,resizable:true},position:{width:510},
    classes:['at-marker-scene-picker'],rejectClose:false,
    content:`<label>Find a scene<input type="search" data-marker-scene-search placeholder="Scene name…"></label>
      <div data-marker-scene-list>${scenes.map(scene=>`<label><input type="checkbox" data-marker-scene value="${travelEsc(scene.id)}"
      ${original.includes(scene.id)?'checked':''}> <span>${travelEsc(scene.name)}</span></label>`).join('')}</div>`,
    render:(_event,app)=>{
      const search=app.element.querySelector('[data-marker-scene-search]');
      const rows=[...app.element.querySelectorAll('[data-marker-scene-list] label')];
      search.oninput=()=>{const query=search.value.trim().toLocaleLowerCase();for(const row of rows)row.hidden=!row.textContent.toLocaleLowerCase().includes(query);};
      search.focus();
    },
    ok:{label:'Save scene links',callback:(_event,button)=>[...button.form.querySelectorAll('[data-marker-scene]:checked')].map(input=>input.value)}
  });
  if(!Array.isArray(result))return;
  if(!game.user.isGM||game.user.id!==owner||game.world.id!==world||game.scenes.get(pin.sceneId)?.notes.get(pin.noteId)!==note||
    JSON.stringify(markerSceneIds(note))!==JSON.stringify(original))throw Error('The marker or its scene links changed. Open it again.');
  const ids=[...new Set(result)];
  if(ids.some(id=>!game.scenes.get(id)))throw Error('A selected scene is no longer available.');
  if(JSON.stringify(ids)!==JSON.stringify(original))await note.setFlag(TRAVEL_MODULE,MARKER_SCENES_FLAG,ids);
}

const markerSceneDialogs=new Set();
async function openMarkerScenes(pin){
  const scenes=mapLinkedScenes(pin);
  if(!scenes.length)return;
  const key=pin.sceneId+':'+pin.noteId;
  if(markerSceneDialogs.has(key))return;
  const owner=game.user.id,world=game.world.id;
  const note=game.scenes.get(pin.sceneId)?.notes.get(pin.noteId);
  const stillLinked=scene=>game.user.isGM&&game.user.id===owner&&game.world.id===world&&
    game.scenes.get(pin.sceneId)?.notes.get(pin.noteId)===note&&mapLinkedScenes(pin).includes(scene);
  let selected=scenes[0].id;
  markerSceneDialogs.add(key);
  try{
    while(stillLinked(scenes.find(scene=>scene.id===selected))){
      const choose=action=>(_event,button)=>({action,id:button.form.elements.scene.value});
      const result=await foundry.applications.api.DialogV2.wait({window:{title:`Linked scenes · ${note.label||note.entry?.name||'Map marker'}`},
        rejectClose:false,
        content:`<label>Scene<select name="scene">${scenes.map(scene=>`<option value="${travelEsc(scene.id)}" ${scene.id===selected?'selected':''}>${travelEsc(scene.name)}</option>`).join('')}</select></label>`,
        buttons:[{action:'preview',label:'Preview for me',callback:choose('preview')},
          {action:'activate',label:'Activate for players…',callback:choose('activate')},{action:'close',label:'Close',callback:()=>null}]});
      if(!result)return;
      selected=result.id;
      const target=scenes.find(scene=>scene.id===selected);
      if(!target||!stillLinked(target))throw Error('The linked scene is no longer available.');
      if(result.action==='activate')return await confirmTravelSceneActivation(target,()=>stillLinked(target));
      await target.view();
    }
  }finally{markerSceneDialogs.delete(key);}
}

function offerMarkerScenes(pin){
  if(mapLinkedScenes(pin).length)void openMarkerScenes(pin).catch(error=>ui.notifications.warn(error.message));
}

function mapSceneActions(point,note) {
  const pin={sceneId:point.sceneId,noteId:note.id};
  const actions=[{label:markerSceneIds(note).length?'Manage scene links…':'Link scenes…',run:()=>manageMarkerScenes(pin)}];
  if(mapLinkedScenes(pin).length)actions.unshift({label:'Open linked scenes…',run:()=>openMarkerScenes(pin)});
  return actions;
}

function travelLinkedScene(ref) {
  const entry = travelApi()?.resolveEntry(ref);
  const source = game.user.isGM && entry?.getFlag(TRAVEL_MODULE, "gapWorld")
    ? entry.getFlag(TRAVEL_MODULE, "worldProfile")?.sourceUuid?.match(/^Scene\.([a-zA-Z0-9]+)$/)?.[1] : null;
  const original = game.scenes.get(entry?.getFlag(TRAVEL_MODULE, TRAVEL_SCENE_FLAG) || source);
  const linked = linkedGapMap(game, original, entry);
  const scene = linked && !linked.keepOverview ? linked.scene : original;
  return travelCanOpenScene(scene) ? scene : null;
}

async function chooseTravelScene(previous) {
  const scenes = game.scenes.contents.map(scene => `<option value="${travelEsc(scene.id)}" ${scene.id === previous ? "selected" : ""}>${travelEsc(scene.name)}</option>`).join("");
  const result = await foundry.applications.api.DialogV2.prompt({
    window:{title:"Link Foundry scene"}, rejectClose:false,
    content:`<label>Scene<select name="partyScene"><option value="">No scene</option>${scenes}</select></label>`,
    ok:{label:"Save scene link",callback:(_event,_button,dialog)=>dialog.element.querySelector('[name="partyScene"]').value}
  });
  if (result && !game.scenes.get(result)) throw Error("That scene is no longer available.");
  return result;
}

async function travelEditScene(ref) {
  if (!game.user?.isGM) return;
  const entry = travelApi()?.resolveEntry(ref);
  if (!entry) return;
  const previous = entry.getFlag(TRAVEL_MODULE, TRAVEL_SCENE_FLAG) || "";
  const owner = game.user.id, worldId = game.world.id;
  const result = await chooseTravelScene(previous);
  if (typeof result !== "string" || !game.user.isGM || game.user.id !== owner || game.world.id !== worldId) return;
  if (entry !== travelApi()?.resolveEntry(ref) || (entry.getFlag(TRAVEL_MODULE, TRAVEL_SCENE_FLAG) || "") !== previous) throw Error("Scene link changed. Open it again.");
  if (result !== previous) await entry.setFlag(TRAVEL_MODULE, TRAVEL_SCENE_FLAG, result);
}

function travelUpdateSceneButtons(_app, root = document.querySelector("#adventurers-tome-app")) {
  for (const button of root?.querySelectorAll("[data-party-view-scene], [data-party-activate-scene]") || []) {
    const scene = travelLinkedScene(button.dataset.partyViewScene || button.dataset.partyActivateScene);
    button.hidden = !scene || Boolean(button.dataset.partyActivateScene && scene.active);
  }
}

async function travelActivateScene(ref) {
  const scene = travelLinkedScene(ref);
  return confirmTravelSceneActivation(scene,()=>travelLinkedScene(ref)===scene);
}

async function confirmTravelSceneActivation(scene,stillLinked) {
  if (!game.user.isGM || !scene || scene.active) return;
  const owner=game.user.id,worldId=game.world.id;
  const confirmed = await foundry.applications.api.DialogV2.confirm({
    window:{title:"Activate scene for players?"}, rejectClose:false,
    content:`<p>Switch the active Foundry scene to <strong>${travelEsc(scene.name)}</strong>?</p>`
  });
  if (confirmed && game.user.isGM && game.user.id === owner && game.world.id===worldId && stillLinked()) await scene.activate();
}

function refreshPartyTravel() {
  Hooks.callAll("adventurersTomePartyTravelChanged");
  travelDraw();
}

Hooks.once("init", () => {
  game.settings.register(TRAVEL_MODULE,TRAVEL_SETTING,{scope:"world",config:false,type:Object,default:{stops:[]},onChange:refreshPartyTravel});
  game.settings.register(TRAVEL_MODULE,TRAVEL_WORLD_MAP,{scope:"world",config:false,type:String,default:"",onChange:refreshPartyTravel});
  game.settings.register(TRAVEL_MODULE,TRAVEL_FLAG_SIZE,{scope:"world",config:false,type:Number,default:DEFAULT_FLAG_SIZE,onChange:travelDraw});
});
function attachPartyTravel() {
  const api = travelApi();
  if (!api?.canView || api.partyTravel) return;
  api.partyTravel = Object.freeze({location:travelLocationInfo, mapActions, state:travelState, resolve:travelResolveStop, isLocation:travelIsLocation, isWaypoint:travelIsWaypoint, drawFlag,drawPartyFootsteps,createFlagGraphic,visibleMarkerName:visibleMapMarkerName,
    basicRouteView,basicFlagHandle,moveBasicFlag,basicUndoAction,mapLinkedScenes,openMarkerScenes,offerMarkerScenes,flagScale:travelFlagScale,editFlagSize:editTravelFlagSize,
    mapLinkedScene:pin=>mapLinkedScenes(pin)[0]||null,
    refresh:refreshPartyTravel});
  document.addEventListener("click", event => {
    const button = event.target.closest?.("#adventurers-tome-app :is([data-party-location], [data-party-change-location], [data-party-travel], [data-party-edit-scene], [data-party-view-scene], [data-party-activate-scene])");
    if (!button) return;
    const {partyTravel, partyEditScene, partyActivateScene, partyViewScene} = button.dataset;
    let result;
    if (button.hasAttribute('data-party-location')) result=focusPartyLocation();
    else if (button.hasAttribute('data-party-change-location')) result=travelOpen(undefined,{positionOnly:true});
    else if (partyTravel !== undefined) result = travelOpen(partyTravel);
    else if (partyEditScene) result = travelEditScene(partyEditScene);
    else if (partyActivateScene) result = travelActivateScene(partyActivateScene);
    else result = travelLinkedScene(partyViewScene)?.view();
    Promise.resolve(result).catch(error=>ui.notifications.error(error.message));
  });
  api.partyTravel.refresh();
}
Hooks.once("ready", attachPartyTravel);
Hooks.once("adventurersTomeCoreApiReady", attachPartyTravel);
Hooks.on("adventurersTomeViewPrepared", travelUpdateSceneButtons);
Hooks.on("canvasReady", refreshPartyTravel);
Hooks.on("canvasTearDown", travelClearOverlay);
Hooks.on("sightRefresh", () => { if (!game.user.isGM && canvas.scene?.tokenVision) travelDraw(); });
for (const hook of ["createNote", "updateNote", "deleteNote", "updateJournalEntry", "deleteJournalEntry", "updateJournalEntryPage", "updateScene", "deleteScene"]) {
  Hooks.on(hook, () => {
    refreshPartyTravel();
    travelUpdateSceneButtons();
  });
}
