// 浏览器演示数据：直接打开 web/ 时替代后端。
import { roomUrl } from './platforms.js';

// ---------------------------------------------------------------- 演示弹幕

const DEMO_DM_USERS = ['夜航星', '看海的人', '阿岚', '小满', '不吃香菜', 'kim', '南风'];
const DEMO_DM_TEXTS = [
  '这波操作可以',
  '前面的等等我',
  '主播今天状态真好',
  '666666',
  '哈哈哈哈哈',
  '这个 BGM 是什么',
  '刚来，讲到哪了',
  '别急，马上就好',
  '打卡打卡',
  '笑死我了',
  '这画质也太清晰了',
  '有没有人一起看',
  '主播能再说一遍吗',
  '这波稳了',
  '我裂开了',
  '好家伙',
  '这操作太秀了',
  '刚下班就来了',
  '这局有点难啊',
  '对面有点东西',
  '弹幕护体[赞]',
  '这歌好听',
  '求个歌单',
  '第一次看，已关注',
  '这个点位记住了',
  '手速真快',
  '老粉报道',
  '看了三年了',
  '今天人好多',
  '这波血赚',
  '别浪别浪',
  '稳住，能赢',
  '这解说有意思',
  '画面好丝滑',
  '主播声音好听',
  '明天还播吗',
];

/// 演示用表情弹幕：内联 SVG，离线打开 web/ 也能看到表情混排效果。
const DEMO_EMOTICON = {
  key: '[赞]',
  url:
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E" +
    "%3Ccircle cx='10' cy='10' r='9' fill='%23ffcd00'/%3E" +
    "%3Ccircle cx='7' cy='8' r='1.3' fill='%23333'/%3E" +
    "%3Ccircle cx='13' cy='8' r='1.3' fill='%23333'/%3E" +
    "%3Cpath d='M6.2 12.2q3.8 3 7.6 0' stroke='%23333' stroke-width='1.3' fill='none' stroke-linecap='round'/%3E" +
    '%3C/svg%3E',
  width: 20,
  height: 20,
};

export function startDemoDanmaku(handler) {
  let index = 0;
  const timer = setInterval(() => {
    const text = DEMO_DM_TEXTS[index % DEMO_DM_TEXTS.length];
    const payload = {
      user: DEMO_DM_USERS[index % DEMO_DM_USERS.length],
      text,
      color: index % 9 === 0 ? 0x66ccff : 0xffffff,
      position: index % 27 === 0 ? 1 : 0,
      system: false,
    };
    if (text.includes(DEMO_EMOTICON.key)) payload.emoticons = [DEMO_EMOTICON];
    handler(payload);
    index += 1;
  }, 300);
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- 演示数据

const DEMO_TITLES = [
  '2026英雄联盟全球总决赛 · 瑞士轮',
  '新版本开荒，先测为敬',
  '深夜点唱，来听一首',
  '今天也要好好打排位',
  '主机区新游首发体验',
  '户外骑行 · 沿海公路',
  '绘画直播 · 角色设计',
  '一起看比赛！',
  '轻松聊天，随便问问',
  '冲榜上分中',
  '音乐电台 · 华语老歌',
  '桌面整理与代码日常',
];
const DEMO_USERS = ['夜航星', '阿澈', '小鹿乱撞', '青柠汽水', '一只猫饼', '远山', '拾光', '南风'];
const DEMO_GRADIENTS = [
  ['#1f3b73', '#0b1224'],
  ['#6e2244', '#1b0b12'],
  ['#174f3f', '#081713'],
  ['#5b3a15', '#1a1006'],
  ['#3c2b6e', '#120d24'],
  ['#622222', '#180808'],
];

function demoCover(index) {
  const [a, b] = DEMO_GRADIENTS[index % DEMO_GRADIENTS.length];
  const title = DEMO_TITLES[index % DEMO_TITLES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="${140 + (index % 5) * 90}" cy="${100 + (index % 3) * 60}" r="120" fill="rgba(255,255,255,.05)"/><text x="32" y="300" fill="rgba(255,255,255,.78)" font-size="34" font-family="Microsoft YaHei UI">${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function demoAvatar(index) {
  const [a, b] = DEMO_GRADIENTS[index % DEMO_GRADIENTS.length];
  const name = DEMO_USERS[index % DEMO_USERS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><text x="100" y="132" text-anchor="middle" fill="rgba(255,255,255,.82)" font-size="84" font-family="Microsoft YaHei UI">${name.slice(0, 1)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function demoAnchors(platform = 'bilibili', count = 8) {
  return Array.from({ length: count }, (_, index) => ({
    platform,
    room_id: String(2000 + index),
    uid: String(480000 + index * 137),
    user_name: DEMO_USERS[index % DEMO_USERS.length],
    avatar: demoAvatar(index),
    live: index % 3 !== 0,
  }));
}

function demoRooms(platform = 'bilibili', count = 30) {
  const areas = ['英雄联盟', '无畏契约', '三角洲行动', 'CS2', '聊天室'];
  return Array.from({ length: count }, (_, index) => ({
    platform,
    room_id: String(1000 + index),
    title: DEMO_TITLES[index % DEMO_TITLES.length],
    user_name: DEMO_USERS[index % DEMO_USERS.length],
    cover: demoCover(index),
    online: Math.max(120, 2800000 - index * 73000),
    area: areas[index % areas.length],
  }));
}

function demoTrees(platform) {
  const groups = {
    bilibili: [
      ['网游', ['英雄联盟', '无畏契约', '三角洲行动', 'CS2', 'APEX英雄', '守望先锋', 'DOTA2', '永劫无间', '魔兽世界']],
      ['手游', ['王者荣耀', '和平精英', '原神', '崩坏：星穹铁道', '第五人格', '明日方舟', '绝区零']],
      ['单机游戏', ['我的世界', '新游推荐', '独立游戏', '恐怖游戏', '生化危机']],
      ['娱乐', ['聊天室', '唱见', '虚拟主播', '户外']],
      ['知识', ['编程', '设计', '语言学习']],
    ],
    douyu: [
      ['网游', ['英雄联盟', 'DOTA2', 'CS2', '绝地求生', '永劫无间']],
      ['手游', ['王者荣耀', '和平精英', '原神']],
      ['娱乐', ['户外', '音乐', '舞蹈']],
    ],
    huya: [
      ['网游', ['英雄联盟', 'CS2', '绝地求生', 'DOTA2']],
      ['手游', ['王者荣耀', '和平精英']],
      ['娱乐', ['户外', '星秀']],
    ],
  };
  return (groups[platform] || groups.bilibili).map(([name, children], parentIndex) => ({
    id: String(parentIndex + 1),
    name,
    children: children.map((child, index) => ({
      id: String(parentIndex * 100 + index),
      name: child,
      parent_id: String(parentIndex + 1),
      pic: '',
    })),
  }));
}

export async function demo(command, args) {
  await new Promise((resolve) => setTimeout(resolve, 120));
  switch (command) {
    case 'recommend':
      return demoRooms(args.platform, args.page > 1 ? 12 : 30);
    case 'search':
      return demoRooms(args.platform, 12).map((room, index) => ({
        ...room,
        title: `${args.keyword} · ${DEMO_TITLES[index % DEMO_TITLES.length]}`,
      }));
    case 'search_anchors':
      return demoAnchors(args.platform);
    case 'categories':
      return demoTrees(args.platform);
    case 'category_rooms':
      return demoRooms(args.platform, 24);
    case 'open_room':
      return {
        key: `${args.platform}:${args.roomId}`,
        detail: {
          platform: args.platform,
          room_id: args.roomId,
          title: DEMO_TITLES[0],
          user_name: DEMO_USERS[0],
          cover: demoCover(0),
          online: 13800000,
          viewers: 12745,
          guard_count: 36,
          live: true,
          area: '英雄联盟',
          intro: '演示房间',
          url: roomUrl(args.platform, args.roomId),
        },
        qualities: ['原画', '蓝光', '高清'],
      };
    case 'play':
      return { urls: [], hls_urls: [], headers: [] };
    case 'resolve_input':
      return { platform: args.current, room_id: args.input, is_short_link: false, raw: args.input };
    default:
      return null;
  }
}
