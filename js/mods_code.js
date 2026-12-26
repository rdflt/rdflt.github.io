'use strict';
// the active mods' code.js, before main.js starts the game (mods.js)
// (the SDK mods' blocks and items finished first - modapi.js; JS 模组在数据阶段注册的代码也在这里跑)
if (self.OpusMC) OpusMC._finish();
self.__MODS_DATA_STAGE = false;
Mods.stage('code');
