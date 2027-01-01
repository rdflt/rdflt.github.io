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
  enter(g,x,y,z){
    if(!self.cloudSeaEnabled || !Mods.has('cloudsea') || g.dim!=='overworld' ||
       g.net || g.p2p || g.headless || g.state!=='play' || !this.frame(g.world,x,y,z)) return false;
    g.worldMeta.cloudReturn=[...g.player.pos];
    g.changeDimension('sky',[4.5,91,.5],()=>{
      const w=g.world;
      if(!w.getBlock(4,90,0)) w.setBlock(4,90,0,BID.quartz_block);
      for(let h=91;h<HEIGHT-1;h++) if(!w.getBlock(4,h,0)&&!w.getBlock(4,h+1,0)){
        g.player.pos[1]=g.player.prev[1]=h; break;
      }
    });
    return true;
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
  tick(g){
    const [x,y,z]=g.player.pos;
    if(y<30 || (Math.floor(x)===0 && Math.floor(z)===0 && y>=91 && y<91.3)){
      g.changeDimension('overworld',g.worldMeta.cloudReturn || [.5,100,.5]);
      return;
    }
    if(g.tickCount%20 || !self.cloudSeaEnabled) return;
    if(g.difficulty && Math.hypot(x-42,z)<12 && !g.entities.some(e=>e.cloudGuard&&!e.dead)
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
