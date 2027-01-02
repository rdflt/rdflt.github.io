'use strict';
// Keep the terrain reader and exit available even after disabling the mod.
const CloudSea = {
  frame(w,x,y,z) {
    for(const [dx,dz] of [[1,0],[0,1]]) for(const offset of [1,2]){
      let valid=true;
      for(let u=0;u<4 && valid;u++) for(let v=0;v<5;v++){
        const edge=u===0||u===3||v===0||v===4;
        if(w.getBlock(x+(u-offset)*dx,y+v-1,z+(u-offset)*dz)!==(edge?BID.glowstone:0)){
          valid=false; break;
        }
      }
      if(valid) return true;
    }
    return false;
  },
  enter(g,x,y,z,held){
    if(!self.cloudSeaEnabled || !Mods.has('cloudsea') || g.dim!=='overworld' ||
       g.net || g.p2pGuest || g.p2pHost || g.headlessHost || g.state!=='play' || !this.frame(g.world,x,y,z)) return false;
    const origin=g.player.pos.slice(), slot=g.player.inv.sel;
    g.changeDimension('sky',[4.5,91,.5],()=>{
      const w=g.world, p=g.player, at=this.landing(p);
      if(!at){
        // Placement runs just before the loading frame switches back to play.
        setTimeout(()=>{
          if(g.world!==w || g.state!=='play') return;
          g.ui.message('云海入口附近没有安全落点，正在返回主世界','#FFAA55');
          g.changeDimension('overworld',origin);
        },0);
        return;
      }
      p.pos=at; p.prev=at.slice();
      g.worldMeta.cloudReturn=origin;
      if(held && g.mode!=='creative' && p.inv.slots[slot]===held) p.inv.slots[slot]=makeStack('bucket');
    });
    return true;
  },
  landing(p){
    const w=p.world;
    // Prefer nearby floors to spawning on top of a tall player build.
    for(const y of [91,92,90,93,89,94,88]) for(let r=0;r<=4;r++){
      for(let x=4-r;x<=4+r;x++) for(let z=-r;z<=r;z++){
        if(Math.max(Math.abs(x-4),Math.abs(z))!==r || (!x && !z)) continue;
        if(w.getBlock(x,y,z) || w.getBlock(x,y+1,z)) continue;
        const at=safeStandAt(p,x,y,z,true);
        if(at) return at;
      }
    }
    // A mined-out island needs support. Never overwrite existing blocks.
    for(let y=91;y<HEIGHT-1;y++){
      if(w.getBlock(4,y,0) || w.getBlock(4,y+1,0)) continue;
      if(!w.getBlock(4,y-1,0)) w.setBlock(4,y-1,0,BID.quartz_block);
      const at=safeStandAt(p,4,y,0,true);
      if(at) return at;
    }
    return null;
  },
  guard(e){
    e.cloudGuard=e.persistent=true;
    e.customName='云殿守卫';
    e.health=e.maxHealth=60;
  },
  reward(g,m){
    const sword=makeStack('diamond_sword',1);
    sword.name='云殿之刃';
    sword.e=[['sharpness',4],['unbreaking',3]];
    g.dropItem(...m.pos,sword);
    g.dropItem(...m.pos,makeStack('amethyst_shard',8));
  },
  async leave(g){
    const m=g.worldMeta, p=g.player;
    const valid=v=>Array.isArray(v) && v.length>=3 && v.slice(0,3).every(Number.isFinite);
    const origin=valid(m.cloudReturn)?m.cloudReturn:valid(m.worldSpawn)?m.worldSpawn:[.5,100,.5];
    const ok=await g.changeDimension('overworld',origin,()=>{
      // The old return point can now be inside a wall, or far above the ground.
      const [x,y,z]=origin.map(Math.floor);
      for(let r=0;r<=2;r++) for(let dx=-r;dx<=r;dx++) for(let dz=-r;dz<=r;dz++){
        if(Math.max(Math.abs(dx),Math.abs(dz))!==r) continue;
        for(const dy of [0,1,-1,2,-2]){
          const at=safeStandAt(p,x+dx,y+dy,z+dz,true);
          if(at){p.pos=at; p.prev=at.slice(); return;}
        }
      }
      for(let h=HEIGHT-2;h>=(g.world.minY||0);h--){
        const at=safeStandAt(p,x,h,z,true);
        if(at){p.pos=at; p.prev=at.slice(); return;}
      }
    });
    if(ok!==false || g.player!==p || g.dim!=='sky' || g.state!=='play') return;
    // Do not reopen the loading screen every tick while standing on the pad.
    p.cloudPadBlocked=true;
    if(p.pos[1]>=30) return;
    // A failed void rescue must not leave the player falling during a retry.
    p.pos=[4.5,91,.5]; p.prev=p.pos.slice(); p.vel=[0,0,0]; p.fallDist=0;
    g.onDimReady=()=>{
      const at=this.landing(p);
      if(at){p.pos=at; p.prev=at.slice();}
      g.ui.message('返回主世界失败，已回到云海入口，请踩萤石重试','#FFAA55');
    };
    g.state='loading';
    g.ui.open(new LoadingScreen(g,'正在回到云海入口…'));
  },
  tick(g){
    const p=g.player, [x,y,z]=p.pos;
    const pad=Math.floor(x)===0 && Math.floor(z)===0 && y>=91 && y<91.3 && g.world.getBlock(0,90,0)===BID.glowstone;
    if(!pad) p.cloudPadBlocked=false;
    if(y<30 || (pad && !p.cloudPadBlocked)){
      this.leave(g);
      return;
    }
    if(g.tickCount%20 || !self.cloudSeaEnabled) return;
    if(g.difficulty && g.world.isLoaded(42,0) && !g.world.getBlock(42,91,0) && !g.world.getBlock(42,92,0) && Math.hypot(x-42,z)<12 && !g.entities.some(e=>e.cloudGuard&&!e.dead)
       && !g.pendingMobs.some(e=>e.cloudGuard) && g.world.getBlock(42,90,0)===BID.amethyst_block){
      const e=createMob(g,'husk',42.5,91,.5);
      this.guard(e);
      g.entities.push(e);
      g.world.setBlock(42,90,0,BID.quartz_block);
    }
  },
  generate(w,cx,cz){
    const ch=new Chunk(cx,cz).beginFlat();
    for(let i=0;i<256;i++){
      const x=cx*16+(i&15),z=cz*16+(i>>4);
      const a=Math.round(x/42),b=Math.round(z/42),u=x-a*42,v=z-b*42;
      const r=Math.hypot(u,v),s=Math.max(Math.abs(u),Math.abs(v));
      const noise=w.nEnd.n2(x/9,z/9);
      const radius=17+noise*3;
      const put=(h,id)=>{ch.blocks[(h<<8)|i]=id;};
      ch.biome[i]=BI.PLAINS;
      w.tintFor(w.grassMap,.3,.6,ch.grass,i*3);
      w.tintFor(w.foliageMap,.3,.6,ch.foliage,i*3);
      if(r>radius){
        if(x>=16&&x<=26&&Math.abs(z)<=1&&x%4!==0) put(90,BID.quartz_block);
        continue;
      }
      const hub=!a&&!b,temple=a===1&&!b;
      const h=hub||temple?90:90+Math.round(12*w.nEnd.n2(a*.71,b*.71)+noise*3);
      for(let j=1;j<=1+Math.floor((radius-r)*.8);j++)
        put(h-j,j<3?BID.dirt:w.nEnd.n2(x+j*.3,z+.37)>.65?BID.amethyst_block:BID.stone);
      put(h,BID.grass_block);
      if(hub && s<=3) put(h,s===0?BID.glowstone:s===3?BID.amethyst_block:BID.quartz_block);
      if(temple && s<=7){
        put(h,s===0?BID.amethyst_block:s===7?BID.glowstone:BID.quartz_block);
        if(s===6 && Math.min(Math.abs(u),Math.abs(v))===6)
          for(let j=1;j<=6;j++) put(h+j,j===6?BID.glowstone:BID.quartz_pillar);
        if(s===6 && Math.abs(v)===6) put(h+6,BID.quartz_block);
      }
      if(!temple && Math.max(Math.abs(u+7),Math.abs(v-5))<=2){
        const tree=hub?90:90+Math.round(12*w.nEnd.n2(a*.71,b*.71));
        for(let k=h+1;k<=tree;k++) put(k,BID.dirt);
        for(let j=4;j<=6;j++) put(tree+j,BID.oak_leaves);
        if(u===-7&&v===5) for(let j=1;j<=5;j++) put(tree+j,BID.oak_log);
      }
    }
    ch.recount();
    return ch;
  }
};
