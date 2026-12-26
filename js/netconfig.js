// Where the room service is (multiplayer/rooms): its HTTPS address, e.g. 'https://mc.example.com'.
// share: the page address put into invite links (default: this page's own); ?rooms=<address> overrides rooms for testing.
// 【离线版 / 静态托管版】默认服务器 = 作者的 OpusMC 服务器（HTTPS），用于账号、云存档（2 槽 × 25 MB）、大厅/联机、服务器 AI、反馈与遥测；
// 首次启动可点「连接默认服务器（推荐）」，也可以「先不连接」纯单机游玩，之后在「选项…」→「服务器…」里改地址。
window.NET_CONFIG = {
  // (port 8443: the IDC drops HTTPS to this name on 443 whenever it can read it - not on its 备案 whitelist - which
  // was every HarmonyOS phone and some others; Caddy serves both ports)
  rooms: '',
  // 首次启动提示「是否连接默认服务器」用的默认服务器；静态版走 HTTPS，避免 HTTPS 页面请求 HTTP 被浏览器拦截。
  defaultServer: 'https://47.242.67.107:8780',
  share: '',
  // 本地联机（PeerJS）的配对服务器；留空 = 官方免费 PeerJS。
  // 填自己的服务器，例如 'wss://mc.example.com:8443/guimc'。也可以在游戏里「本地联机 → 联机服务器」设置，
  // 或者用 ?peer=wss://... 打开一次。只交换 WebRTC 握手，世界数据仍是两台设备直传。
  peer: '',
};
