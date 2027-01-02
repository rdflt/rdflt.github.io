'use strict';
// The block metadata is the source of truth for players, hoppers, comparators and saves.
const Compost = (() => {
  const chance = new Map();
  const group = (rate,keys) => keys.split(' ').forEach(k=>chance.set(k,rate));
  group(.3,'short_grass grass fern kelp dried_kelp seagrass sweet_berries glow_berries mangrove_propagule small_dripleaf moss_carpet pale_moss_carpet pink_petals wildflowers leaf_litter hanging_roots');
  group(.5,'cactus sugar_cane vines vine tall_grass large_fern melon_slice dried_kelp_block twisting_vines weeping_vines flowering_azalea_leaves');
  group(.65,'apple beetroot carrot potato wheat cocoa_beans pumpkin carved_pumpkin melon moss_block pale_moss_block azalea big_dripleaf sea_pickle lily_pad mushroom_stem brown_mushroom red_mushroom crimson_fungus warped_fungus nether_wart crimson_roots warped_roots shroomlight spore_blossom torchflower pitcher_plant sunflower peony lilac rose_bush dandelion poppy cornflower blue_orchid allium azure_bluet oxeye_daisy lily_of_the_valley wither_rose');
  group(.85,'bread baked_potato cookie hay_block brown_mushroom_block red_mushroom_block flowering_azalea nether_wart_block warped_wart_block');
  group(1,'cake pumpkin_pie');
  const rate = s => {
    const k=s && ITEMS[s.id]?.key;
    if(!k) return 0;
    return chance.get(k) || (/_seeds$|_leaves$|_sapling$|^torchflower_seeds$/.test(k) ? .3 : /_tulip$/.test(k) ? .65 : 0);
  };
  const level=(w,x,y,z)=>w.getMeta(x,y,z);
  function set(g,x,y,z,n) {
    const w=g.world;
    w.setMeta(x,y,z,n);
    if(n===7) w.schedule(x,y,z,20);
    RS.wake(x,y,z);
  }
  function feed(g,x,y,z,s) {
    const n=level(g.world,x,y,z), prob=rate(s);
    if(!prob || n>=7) return false;
    const up=n===0 || Math.random()<prob;
    if(up) set(g,x,y,z,n+1);
    Sound.ev(up?'block.composter.fill_success':'block.composter.fill',[x,y,z],1,1);
    return true;
  }
  function ready(w,x,y,z) {
    if(w.getBlock(x,y,z)!==BID.composter || level(w,x,y,z)!==7 || !w.listener) return;
    set(w.listener,x,y,z,8);
    Sound.ev('block.composter.ready',[x,y,z],1,1);
  }
  function use(g,x,y,z) {
    const p=g.player, n=level(g.world,x,y,z);
    if(n===8) {
      set(g,x,y,z,0);
      g.dropItem(x+.5,y+1.1,z+.5,makeStack('bone_meal'));
      Sound.ev('block.composter.empty',[x,y,z],1,1);
    } else if(feed(g,x,y,z,p.inv.held)) useOne(g,p);
    else if(!rate(p.inv.held)) return false;
    return true;
  }
  function container(g,x,y,z) {
    const n=()=>level(g.world,x,y,z);
    return { size:1,max:1,
      get:()=>n()===8?makeStack('bone_meal'):null,
      set:(i,s)=>{ if(s) feed(g,x,y,z,s); else if(n()===8) set(g,x,y,z,0); },
      canIn:(i,s,side)=>side==='up' && n()<7 && rate(s)>0,
      canOut:(i,side)=>side==='down' && n()===8 };
  }
  return {use,ready,container};
})();
BLOCKS[BID.composter].onUse=Compost.use;

const Cauldrons=(()=>{
  const water=BID.water_cauldron, lava=BID.lava_cauldron, snow=BID.powder_snow_cauldron, empty=BID.cauldron;
  const buckets=new Map([['water_bucket',water],['lava_bucket',lava],['powder_snow_bucket',snow]]);
  const level=(w,x,y,z,id)=>id===empty?0:id===lava?3:+Features.propOf(id,w.getMeta(x,y,z),'level');
  function change(w,x,y,z,id,n) {
    const meta=n && id!==lava?Features.withProp(id,0,'level',n):0;
    return w.setBlock(x,y,z,n?id:empty,meta);
  }
  function use(g,x,y,z) {
    const w=g.world, p=g.player, s=p.inv.held, k=s && ITEMS[s.id]?.key;
    const id=w.getBlock(x,y,z), n=level(w,x,y,z,id);
    let sound;
    if(buckets.has(k)) {
      const next=buckets.get(k);
      if(id===next && n===3) return true;
      if(!change(w,x,y,z,next,3)) return true;
      useOne(g,p,'bucket');
      sound=next===lava?'item.bucket.empty_lava':'item.bucket.empty';
    } else if(k==='bucket') {
      if(n!==3) return true;
      if(!change(w,x,y,z,id,0)) return true;
      swapHeld(g,p,id===lava?'lava_bucket':id===snow?'powder_snow_bucket':'water_bucket');
      sound=id===lava?'item.bucket.fill_lava':'item.bucket.fill';
    } else if(k==='glass_bottle' && id===water) {
      if(!change(w,x,y,z,water,n-1)) return true;
      swapHeld(g,p,'potion',{pot:'water'}); sound='item.bottle.fill';
    } else if(k==='potion' && s.pot==='water' && (id===empty || id===water) && n<3) {
      if(!change(w,x,y,z,water,n+1)) return true;
      useOne(g,p,'glass_bottle'); sound='item.bottle.empty';
    } else return false;
    Sound.ev(sound,[x,y,z],1,1);
    return true;
  }
  // Only the tip ticks. All sections must point down, with a solid support
  // directly below a source. Neither a flowing block nor an obstruction drips.
  function drip(g,x,y,z,id,meta,roll=Math.random()) {
    const w=g.world;
    if(roll>=.17578125 || Features.propOf(id,meta,'thickness')!=='tip' || w.isWaterlogged(x,y,z)) return;
    let top=y;
    while(top<HEIGHT-2 && w.getBlock(x,top,z)===id) {
      if(top-y>=11 || Features.propOf(id,w.getMeta(x,top,z),'vertical_direction')!=='down') return;
      top++;
    }
    if(!BLOCKS[w.getBlock(x,top,z)]?.solid) return;
    const src=w.getBlock(x,top+1,z);
    if((src!==WATER && src!==LAVA) || w.getMeta(x,top+1,z)!==0 || (src===LAVA && roll>=.05859375)) return;
    for(let i=y-1;i>=Math.max(0,y-11);i--) {
      const dest=w.getBlock(x,i,z);
      if(!dest) continue;
      if(dest!==empty && !(src===WATER && dest===water)) return;
      const n=level(w,x,i,z,dest);
      if(n<3 && change(w,x,i,z,src===LAVA?lava:water,src===LAVA?3:n+1))
        Sound.ev(src===LAVA?'block.pointed_dripstone.drip_lava_into_cauldron':'block.pointed_dripstone.drip_water_into_cauldron',[x,i,z],1,1);
      return;
    }
  }
  for(const id of [empty,lava,water,snow]) BLOCKS[id].onUse=use;
  BLOCK_RANDOM_TICK.pointed_dripstone=drip;
  return {drip};
})();
