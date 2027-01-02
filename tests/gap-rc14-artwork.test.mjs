import assert from "node:assert/strict";
import test from "node:test";
import {rc14ArtworkChanges,rc14ProjectionBinding,readRc14Image} from "../scripts/gap-rc14-artwork.mjs";

test("accepted GAP artwork replaces manual and stale files and retains an identical projection",()=>{
  const installed = {portrait:{path:"portrait-new"},token:{path:"token-new"}};
  assert.deepEqual(rc14ArtworkChanges({portrait:"manual",token:"token-384"},installed),
    {portrait:"portrait-new",token:"token-new"});
  assert.deepEqual(rc14ArtworkChanges({portrait:"portrait-new",token:"token-new"},installed),{});
  assert.deepEqual(rc14ArtworkChanges({portrait:"placeholder",token:"placeholder"},{}),{});
});

test("only the correct role and explicitly granted projection can become an Actor image",()=>{
  const sourcePath = "assets/tokens/npcs/approved.webp";
  const media = {purpose:"token",visibility:"gm-private",defaultVisible:false,revealPolicy:"never",
    grantOnlyWithProjectionOrReveal:true,sourcePath,sha256:"a".repeat(64),sourceAssetId:"source"};
  const asset = {path:sourcePath,id:"source",visibility:"gm-private"};
  assert.equal(rc14ProjectionBinding(media,"token",asset),true);
  assert.equal(rc14ProjectionBinding(media,"portrait",asset),false);
  assert.equal(rc14ProjectionBinding({...media,grantOnlyWithProjectionOrReveal:false},"token",asset),false);
  assert.equal(rc14ProjectionBinding({...media,sourcePath:"private-media/full-art/secret.webp"},"token"),false);
  assert.equal(rc14ProjectionBinding({...media,sourceAssetId:null},"token",asset),false);
  assert.equal(rc14ProjectionBinding({...media,sourceAssetId:null},"token",{...asset,visibility:"player-revealable"}),true);
});

test("archive artwork rejects a mismatched binding checksum before reading any image",async ()=>{
  const path = "assets/tokens/approved.webp";
  const archive = {paths:[path],checksum:()=> "archived",read:async()=>new Uint8Array([0])};
  await assert.rejects(readRc14Image(archive,path,"token","other"),/checksum/);
  assert.equal((await readRc14Image(archive,path,"token","archived")).type,"image/webp");
});
