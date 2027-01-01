'use strict';
// 单机伙伴只在当前世界拥有一份数据，活动目标和任务不跨世界保存。
const JingSurvival = (() => {
  const local = g => g && g.state === 'play' && g.worldMeta && !g.net && !g.headlessHost &&
    !g.p2pGuest && !g.p2pHost && g.player && g.player.health > 0 && !g.player.deathTime &&
    (g.mode === 'survival' || g.mode === 'creative');
  const jobs = { follow:'跟随', wait:'原地等待', guard:'护卫', pickup:'拾取', wood:'砍树', ore:'挖矿', farm:'收割', home:'带路' };
  const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  const name = s => s && ITEMS[s.id] ? ITEMS[s.id].cn : '空';
  const bar = (g,text) => { g.ui.actionBar = {text, t:performance.now(), color:'#7FE3FF'}; };
  const tell = (g,text) => { g.ui.message('鲸鲸 › '+text,'#7FE3FF'); bar(g,text); };
  const slots = Array.from({length:9},(_,i)=>i);
  function clear(g, from, to, block) {
    const n = dist(from,to);
    if (n < .01) return true;
    const hit = g.raycast(from,to.map((v,i)=>(v-from[i])/n),n,false,true);
    return !hit || !!(block && hit.pos.every((v,i)=>v===block[i]));
  }
  class Partner extends Living {
    constructor(g, data) {
      const p=g.player.pos;
      super(g,p[0],p[1]+1,p[2],.38,.38,20);
      this.data=data;
      this.health=Number.isFinite(data.hp)?clamp(data.hp,0,20):20;
      this.job='follow';
      this.bag=new Inventory();
      this.bag.slots=data.bag;
      this.cool=0;
      this.stuck=0;
      this.flying=true;
    }
    setJob(job) {
      this.job=job;
      this.target=null;
      this.stuck=0;
      this.work=0;
      this.done=0;
      this.queue=[];
      this.idle=0;
    }
    finish(msg) { this.setJob('follow'); tell(this.game,msg); }
    wear() {
      const s=this.data.gear;
      if (!s || this.game.mode==='creative' || unbreakingSkips(s,false)) return;
      s.dmg=(s.dmg||0)+1;
      if (s.dmg>=ITEMS[s.id].durability) {
        this.data.gear=null;
        this.finish(name(s)+' 已损坏');
      }
    }
    // Pick one visible trunk or vein per order. Never scan for buried ore.
    valid(q) {
      const w=this.world, [x,y,z]=q;
      if(y<0 || y>=HEIGHT) return false;
      const id=w.getBlock(x,y,z), b=BLOCKS[id];
      if (!b || !id || !w.isLoaded(x,z) || b.hardness<0) return false;
      if (this.job==='wood') return /_log$/.test(b.key) && !b.key.startsWith('stripped_');
      if (this.job==='ore') return /_ore$/.test(b.key) && this.game.canHarvest(id,this.data.gear);
      if (this.job!=='farm' || !/^(wheat|carrots|potatoes|beetroots)$/.test(b.key)) return false;
      const m=w.getMeta(x,y,z);
      return (id===64 ? m : +Features.propOf(id,m,'age')) >= (b.key==='beetroots'?3:7);
    }
    plan() {
      const g=this.game, p=g.player, w=this.world, origin=p.pos.map(Math.floor);
      const eye=[p.pos[0],p.pos[1]+p.eye(),p.pos[2]];
      let list=[];
      for(let x=origin[0]-5;x<=origin[0]+5;x++)
        for(let z=origin[2]-5;z<=origin[2]+5;z++)
          for(let y=origin[1]-2;y<=origin[1]+5;y++) {
            const q=[x,y,z];
            if(!this.valid(q)) continue;
            const center=q.map(v=>v+.5);
            if(dist(eye,center)>5.5 || !clear(g,eye,center,q)) continue;
            if(this.job==='wood') {
              // Only choose trunks with foliage above them, not bare log posts.
              let leaves=false;
              for(let i=1;i<=7;i++) {
                const b=BLOCKS[w.getBlock(x,y+i,z)];
                if(b && b.key.endsWith('_leaves')) { leaves=true; break; }
                if(!b || !b.key.endsWith('_log')) break;
              }
              if(!leaves) continue;
            }
            list.push({q,center,id:w.getBlock(...q),d:dist(eye,center)});
          }
      list.sort((a,b)=>a.d-b.d);
      if (!list.length) return [];
      const first=list[0];
      if(this.job==='wood') {
        const [x,y,z]=first.q;
        let bottom=y;
        while(bottom>y-5 && w.getBlock(x,bottom-1,z)===first.id) bottom--;
        list=[];
        for(let i=bottom;i<bottom+8 && w.getBlock(x,i,z)===first.id;i++)
          list.push({q:[x,i,z],center:[x+.5,i+.5,z+.5],id:first.id});
        list.reverse();
      } else if(this.job==='ore') {
        const vein=[first];
        for(const a of vein) for(const b of list)
          if(b.id===a.id && !vein.includes(b) && dist(a.q,b.q)===1) vein.push(b);
        list=vein;
      }
      return list.slice(0,12);
    }
    fly(t) {
      const d=dist(t,this.pos);
      if(d<.08) return;
      const k=Math.min(.32/d,.32);
      this.move(...t.map((v,i)=>(v-this.pos[i])*k));
      this.stuck=dist(this.prev,this.pos)<.012 ? this.stuck+1 : 0;
    }
    nearby(guard) {
      let best=null, limit=6;
      for(const e of this.game.entities) {
        if(e.dead || (guard ? !(e instanceof Mob && e.T.hostile && e.health>0 && !e.deathTime) :
          !(e instanceof ItemEntity && e.pickup<=0 && e.stack && e.stack.count>0))) continue;
        const d=dist(this.game.player.pos,e.pos);
        if(d>=limit || !clear(this.game,this.pos,[e.pos[0],e.pos[1]+e.h*.5,e.pos[2]])) continue;
        best=e; limit=d;
      }
      return best;
    }
    interact(e) {
      const g=this.game;
      const t=[e.pos[0],e.pos[1]+e.h*.5,e.pos[2]];
      if(e.dead || e.deathTime || !g.entities.includes(e) || dist(e.pos,g.player.pos)>7 || !clear(g,this.pos,t)) { this.target=null; return; }
      this.fly(t);
      if(dist(this.pos,t)>(this.job==='guard'?1.5:.85) || this.cool) return;
      if(this.job==='guard') {
        this.cool=24;
        const gear=this.data.gear, sword=gear && ITEMS[gear.id] && ITEMS[gear.id].tool && ITEMS[gear.id].tool.type==='sword';
        if(e.hurt(sword?Math.min(7,ITEMS[gear.id].attack||4):2,{type:'mob',knockFrom:this.pos})) {
          for(let i=0;i<5;i++) g.particles.spawn('crit',...t,(Math.random()-.5)*.2,.1,(Math.random()-.5)*.2);
          if(sword) this.wear();
          if(e.health>0) this.health=Math.max(0,this.health-Math.max(1,Math.ceil((e.T.attack||2)/2)));
          this.data.hp=this.health;
          if(!this.health) this.finish('我受伤了，休息一下再战斗');
          else bar(g,'护卫 · 生命 '+this.health+'/20');
        }
      } else if(e.pickup<=0) {
        const left=this.bag.add(e.stack,slots);
        if(left===e.stack.count) this.finish('背包放不下了，请取回物品');
        else {
          bar(g,'拾取 '+name(e.stack)+' × '+(e.stack.count-left));
          if(left) e.stack.count=left; else e.dead=true;
          Sound.pop(this.pos);
        }
        this.target=null;
      }
      Jing.pulse=performance.now();
    }
    harvest() {
      const g=this.game, a=this.queue[0];
      if(!a) { this.finish('已完成 '+this.done+' 处采集，掉落物留在原地'); return; }
      if(dist(g.player.pos,a.center)>9 || this.world.getBlock(...a.q)!==a.id || !this.valid(a.q)) {
        this.queue.shift(); this.work=0; return;
      }
      this.fly(a.center);
      if(dist(this.pos,a.center)>1.4 || !clear(g,this.pos,a.center,a.q)) {
        if(++this.idle>80) this.finish('到不了目标，请靠近后再试');
        return;
      }
      this.idle=0;
      if(++this.work<(this.job==='farm'?10:32)) return;
      this.work=0; this.queue.shift();
      g.breakLocalBlock(...a.q,false,false,this);
      this.done++;
      Jing.pulse=performance.now();
    }
    tick() {
      const g=this.game, p=g.player, pos=p.pos;
      this.savePrev(); this.age++;
      if(this.cool) this.cool--;
      if(this.job!=='guard' && this.health<20 && this.age%60===0) this.data.hp=++this.health;
      if(this.job==='wait') return;
      if(dist(pos,this.pos)>12 || this.stuck>45) {
        this.pos=[pos[0],pos[1]+1,pos[2]]; this.savePrev(); this.stuck=0;
        if(this.job!=='follow' && this.job!=='home') this.finish('回到你身边了');
      }
      if(this.job==='home') {
        const home=this.data.home;
        if(!home || home.dim!==g.dim) return this.finish('家在其他维度');
        const [x,y,z]=home.pos, dx=x-pos[0], dz=z-pos[2], d=Math.hypot(dx,dz);
        if(d<2 && Math.abs(y-pos[1])<3) return this.finish('到家啦！');
        const k=Math.min(1,2.5/Math.max(d,.1));
        this.fly([pos[0]+dx*k,pos[1]+1.4,pos[2]+dz*k]);
        if(this.age%10===0) bar(g,'家 · '+Math.round(dist(pos,home.pos))+' 格  '+(Math.abs(dx)>1?(dx>0?'东':'西'):'')+(Math.abs(dz)>1?(dz>0?'南':'北'):'')+'  高度 '+Math.floor(y+(g.world.minY||0)));
        return;
      }
      if(['wood','ore','farm'].includes(this.job)) return this.harvest();
      if(this.job==='guard'||this.job==='pickup') {
        if(!this.target && this.age%6===0) this.target=this.nearby(this.job==='guard');
        if(this.target) return this.interact(this.target);
      }
      const a=p.yaw;
      // Keep the whale just inside the player's field of view, away from the crosshair.
      const forward=g.perspective===0 ? 1.8 : .4;
      const side=g.perspective===0 ? 1.16 : .92;
      this.fly([pos[0]+side*Math.cos(a)-forward*Math.sin(a),pos[1]+1.78,pos[2]-side*Math.sin(a)-forward*Math.cos(a)]);
    }
  }
  function get(g) {
    const d=g.worldMeta.jingPartner;
    if(!d || !d.active || !Array.isArray(d.bag) || d.bag.length!==9) return null;
    if(!g.jingPartner || g.jingPartner.data!==d || g.jingPartner.world!==g.world) {
      g.jingPartner=new Partner(g,d);
    }
    return g.jingPartner;
  }
  function act(g,key) {
    if(!local(g)) return '仅限单人生存或创造世界';
    if(!Companion.on(g)) {
      if(key!=='follow') return '点「跟我来」开启鲸鲸';
      g.settings.jingOn=true;
      g.saveSettings();
    }
    let a=get(g);
    if(key==='off') {
      if(a) a.data.active=false;
      g.jingPartner=null;
      return '已休息，装备与背包保留';
    }
    if(!a) {
      const d=g.worldMeta.jingPartner;
      if(d && Array.isArray(d.bag) && d.bag.length===9) d.active=true;
      else g.worldMeta.jingPartner={active:true,hp:20,gear:null,bag:Array(9).fill(null)};
      a=get(g);
    }
    const d=a.data, inv=g.player.inv;
    if(key==='mark') {
      d.home={dim:g.dim,pos:g.player.pos.slice()};
      return '记住家了 · '+d.home.pos.map((v,i)=>Math.floor(v+(i===1?(g.world.minY||0):0))).join(' ');
    }
    if(key==='home' && (!d.home || d.home.dim!==g.dim)) return '请先在当前维度标记家';
    if(key==='gear') {
      const s=inv.held, def=s && ITEMS[s.id];
      if(s && !(def && def.tool && ['pickaxe','axe','sword'].includes(def.tool.type) && s.count===1)) return '手持斧、镐或剑，空手可取回装备';
      a.setJob('follow');
      inv.slots[inv.sel]=d.gear; d.gear=s;
      return '装备 · '+name(s);
    }
    if(key==='take') {
      if(a.job==='pickup') a.setJob('follow');
      if(!d.bag.some(Boolean)) return '背包是空的';
      for(const i of slots) {
        const s=d.bag[i];
        if(!s) continue;
        const left=inv.add(s);
        if(left) s.count=left; else d.bag[i]=null;
      }
      return d.bag.some(Boolean)?'背包已满，剩余物品由我保管':'物品已取回';
    }
    if(key==='guard' && a.health<5) return '生命不足，恢复至 5 点后再试';
    const tool=d.gear && ITEMS[d.gear.id] && ITEMS[d.gear.id].tool;
    if(key==='ore' && (!tool || tool.type!=='pickaxe')) return '请先给我装备镐';
    if(key==='wood' && (!tool || tool.type!=='axe')) return '请先给我装备斧';
    a.setJob(key);
    if(['wood','ore','farm'].includes(key)) {
      a.queue=a.plan();
      if(!a.queue.length) {
        a.setJob('follow');
        return {wood:'附近没有可见的带叶树干',ore:'附近没有这把镐能采的可见矿石',farm:'附近没有成熟作物'}[key];
      }
    }
    return '已开始'+jobs[key];
  }
  const buttons=[
    ['跟我来','follow'],['原地等待','wait'],['保护我','guard'],['拾取物品','pickup'],
    ['砍树','wood'],['挖矿','ore'],['收割','farm'],['交换装备','gear'],
    ['标记家','mark'],['带我回家','home'],['取回物品','take'],['休息','off']
  ];
  class Panel extends MenuScreen {
    constructor(g,parent) { super(g,'鲸鲸 · 生存伙伴'); this.parent=parent; this.pauses=true; }
    layout() {
      const g=this.game,u=g.ui,cx=Math.floor(u.w/2),w=Math.min(146,cx-6);
      const step=Math.min(24,Math.floor((u.h-78)/7)), y=Math.floor((u.h-7*step+54)/2);
      this.titleY=y-68;
      this.widgets=buttons.map(([label,key],i)=>({
        x:cx+(i%2?2:-w-2),y:y+Math.floor(i/2)*step,w,h:step-2,label,
        gold:!!(get(g) && get(g).job===key),
        onClick:()=>{ this.note=act(g,key); this.layout(); }
      }));
      this.widgets.push({x:cx-w,y:y+6*step,w:2*w,h:step-2,label:'返回游戏',onClick:()=>g.ui.close()});
    }
    drawExtra(u) {
      const g=this.game,a=get(g),d=g.worldMeta.jingPartner,cx=Math.floor(u.w/2),y=this.titleY;
      const line=(s,dy,color)=>Font.center(u.ctx,fitText(s,u.w-8),cx,y+dy,color);
      line(a?jobs[a.job]+' · 生命 '+a.health+'/20 · 装备 '+name(d.gear):'点「跟我来」召唤 · 单机离线可用',14,'#7FE3FF');
      for(const i of slots) {
        const x=cx-90+i*20;
        u.ctx.fillStyle='#17202bbb'; u.ctx.fillRect(x,y+26,18,18);
        if(d && d.bag && d.bag[i]) u.drawItem(d.bag[i],x+1,y+27);
      }
      line(this.note || '手持斧、镐或剑交换装备，空手取回',51,'#FFFFAA');
    }
    onEsc() { if(this.parent) this.game.ui.open(this.parent); else this.game.ui.close(); }
  }
  const commands=new Map(buttons);
  for(const [k,v] of Object.entries({跟随:'follow',跟着我:'follow',等我:'wait',停下:'wait',护卫:'guard',拾取:'pickup',捡东西:'pickup',收获:'farm',收菜:'farm',装备:'gear',记住这里:'mark',记住家:'mark',回家:'home',取回:'take',背包:'menu',伙伴:'menu',生存伙伴:'menu'})) commands.set(k,v);
  function open(g,parent) { g.ui.hideInput(); g.ui.open(new Panel(g,parent)); }
  function command(g,text) {
    if(!local(g)) return false;
    const key=commands.get(String(text).trim().replace(/^(鲸鲸[，, ]*)?(请)?(帮我)?/,'').replace(/[!！。]+$/,''));
    if(!key) return false;
    if(key==='menu') open(g); else tell(g,act(g,key));
    return true;
  }
  return {local,open,command,
    tick(g) {
      if(!local(g) || !Companion.on(g)) { g.jingPartner=null; return; }
      const a=get(g);
      if(a) a.tick();
    },
    current(g) { return local(g) && Companion.on(g) ? get(g) : null; }
  };
})();
