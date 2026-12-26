'use strict';
// the active mods' data.js, between the vanilla data files and blocks.js (mods.js)
// （这个标记让本地 JS 模组在数据阶段调用 OpusMC.code 时先排队，别提前把 _finish 跑掉）
self.__MODS_DATA_STAGE = true;
Mods.stage('data');
