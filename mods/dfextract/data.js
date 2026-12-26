'use strict';
// 方块撤离行动 (Block Extraction) —— 内置模组：把《方块撤离行动》的撤离射击玩法搬进 OpusMC。
// 只有物品、箱子和撤离信标，行动流程（跳点、搜刮、AI、撤离、仓库、商人）在 code.js
(function () {
  const S = self;
  const TEX = ['item_terminal', 'crate_common', 'crate_rare', 'crate_safe', 'beacon',
    'weapon_knife', 'gun_m4a1', 'gun_ak47', 'gun_mp5', 'gun_glock', 'gun_awm', 'gun_m249',
    'item_bandage', 'item_medkit', 'item_bigmed', 'item_adren', 'item_pass',
    'armor_vest2', 'armor_vest4', 'armor_vest6',
    'loot_nails', 'loot_photo', 'loot_toothpaste', 'loot_gloves', 'loot_battery9v', 'loot_led',
    'loot_dvd', 'loot_rechbat', 'loot_wrench', 'loot_letter', 'loot_usb', 'loot_paint', 'loot_cement',
    'loot_game', 'loot_pendant', 'loot_mainboard', 'loot_soundcard', 'loot_gamepad', 'loot_soundcard2',
    'loot_flashlight', 'loot_cpu', 'loot_plan', 'loot_filter', 'loot_trophy', 'loot_coin',
    'loot_antenna', 'loot_goldbar', 'loot_turtle', 'loot_nas', 'loot_tank'];
  S.OpusMC._prelude('dfextract', { name: '方块撤离行动', version: '1.0.0', textures: TEX });

  // 战利品：名字、贴图、稀有度、估价（原游戏的数值，按 1/10 缩到 OpusMC 的经济里）
  const LOOT = [
    ['loot_nails', '一盒钉子', 'common', 300],
    ['loot_photo', '人像照片', 'common', 200],
    ['loot_toothpaste', '含氟牙膏', 'common', 200],
    ['loot_gloves', '外科手套', 'common', 100],
    ['loot_battery9v', '9V电池', 'common', 300],
    ['loot_led', 'LED灯管', 'common', 300],
    ['loot_dvd', 'DVD光驱', 'uncommon', 400],
    ['loot_rechbat', '充电电池组', 'uncommon', 300],
    ['loot_wrench', '便携液压扳手', 'uncommon', 200],
    ['loot_letter', '个人信笺', 'uncommon', 300],
    ['loot_usb', 'U盘', 'rare', 900],
    ['loot_paint', '一桶油漆', 'rare', 2100],
    ['loot_cement', '一包水泥', 'rare', 5000],
    ['loot_game', '经典战术游戏', 'rare', 1100],
    ['loot_pendant', '“起舞的女郎”挂饰', 'rare', 1400],
    ['loot_mainboard', 'ASOS电脑主板', 'rare', 4100],
    ['loot_soundcard', 'HIFI声卡', 'rare', 2500],
    ['loot_gamepad', 'GS5 手柄', 'rare', 3100],
    ['loot_soundcard2', '专业声卡', 'rare', 3700],
    ['loot_flashlight', 'OLIGHT 手电', 'rare', 5300],
    ['loot_cpu', 'CPU', 'epic', 6300],
    ['loot_plan', 'A作战计划书', 'epic', 9800],
    ['loot_filter', 'E型滤毒罐', 'epic', 7100],
    ['loot_trophy', '优秀雇员奖杯', 'epic', 7000],
    ['loot_coin', '亮闪闪的海盗金币', 'epic', 5700],
    ['loot_antenna', 'MC卫星通信天线', 'epic', 22800],
    ['loot_goldbar', '万足金条', 'epic', 32700],
    ['loot_turtle', '乙巳玄武', 'epic', 30600],
    ['loot_nas', '云存储阵列', 'epic', 133800],
    ['loot_tank', '主战坦克模型', 'epic', 213400],
  ];
  // code.js 卖出、估价都用这张表（值和上面一致）
  S.DF_LOOT = {};
  LOOT.forEach(([tex, name, rar, value]) => { S.DF_LOOT['dfextract_' + tex.replace(/^loot_/, 'loot_')] = { name, value, rar }; });

  const items = {
    dfextract_terminal: { name: '行动终端', texture: 'item_terminal', stack: 1, desc: '拿着它右键打开撤离行动界面' },
    dfextract_weapon_knife: { name: '战术匕首', texture: 'weapon_knife', tool: { type: 'sword', level: 2, speed: 1.5 }, attack: 7, durability: 600 },
    dfextract_gun_m4a1: { name: 'M4A1 卡宾枪', texture: 'gun_m4a1', gun: { kind: 'tacz_m4a1' } },
    dfextract_gun_ak47: { name: 'AK-47 突击步枪', texture: 'gun_ak47', gun: { kind: 'tacz_ak47' } },
    dfextract_gun_mp5: { name: 'MP5A5 冲锋枪', texture: 'gun_mp5', gun: { kind: 'tacz_hk_mp5a5' } },
    dfextract_gun_glock: { name: '格洛克 17', texture: 'gun_glock', gun: { kind: 'tacz_glock_17' } },
    dfextract_gun_awm: { name: 'AWM 狙击步枪', texture: 'gun_awm', gun: { kind: 'tacz_ai_awp' } },
    dfextract_gun_m249: { name: 'M249 轻机枪', texture: 'gun_m249', gun: { kind: 'tacz_m249' } },
    dfextract_med_bandage: { name: '绷带', texture: 'item_bandage', stack: 8 },
    dfextract_med_kit: { name: '急救包', texture: 'item_medkit', stack: 4 },
    dfextract_med_big: { name: '战地医疗箱', texture: 'item_bigmed', stack: 2 },
    dfextract_med_adren: { name: '肾上腺素', texture: 'item_adren', stack: 4 },
    dfextract_armor2: { name: '二级防弹衣', texture: 'armor_vest2', armor: { slot: 'chest', points: 7, toughness: 0 }, durability: 240 },
    dfextract_armor4: { name: '四级防弹衣', texture: 'armor_vest4', armor: { slot: 'chest', points: 12, toughness: 2 }, durability: 420 },
    dfextract_armor6: { name: '六级重甲', texture: 'armor_vest6', armor: { slot: 'chest', points: 18, toughness: 4 }, durability: 700 },
    dfextract_pass: { name: '军事通行证', texture: 'item_pass', stack: 1, desc: '开保险箱用；开一次少一张' },
  };
  LOOT.forEach(([tex, name, rar, value]) => {
    items['dfextract_' + tex] = { name, texture: tex, stack: 16, rarity: rar };
  });

  S.OpusMC.data('dfextract', {
    tab: { name: '方块撤离行动', icon: 'dfextract_terminal' },
    blocks: {
      dfextract_crate_common: { name: '补给箱', texture: 'crate_common', hardness: 1.2, drops: 'none', sound: 'wood' },
      dfextract_crate_rare: { name: '军用物资箱', texture: 'crate_rare', hardness: 2, drops: 'none', sound: 'wood' },
      dfextract_crate_safe: { name: '保险箱', texture: 'crate_safe', hardness: 3, drops: 'none', sound: 'stone' },
      dfextract_beacon: { name: '撤离信标', texture: 'beacon', hardness: 0.6, drops: 'none', light: 14, sound: 'stone' },
    },
    items,
    recipes: [
      { type: 'shaped', pattern: ['IRI', 'RSR', 'IRI'], key: { I: 'iron_ingot', R: 'redstone', S: 'string' }, result: 'dfextract_crate_common' },
      { type: 'shaped', pattern: ['GGG', 'GIG', 'GGG'], key: { G: 'glass', I: 'iron_ingot' }, result: 'dfextract_terminal' },
      { type: 'shaped', pattern: [' I ', 'IGI', ' I '], key: { I: 'iron_ingot', G: 'glowstone_dust' }, result: 'dfextract_beacon' },
      { type: 'shaped', pattern: ['SS', 'S '], key: { S: 'stick' }, result: 'dfextract_weapon_knife' },
    ],
  });
})();
