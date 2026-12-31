// 同步包 v3：字典 + 数组表的紧凑编码，解码后还原成与 v2 包相同的规范结构供导入逻辑使用。
// 字典：平台表 p、图片 URL 表 u、设备表 i（[id, 名字]）；
// 数组表：关注 f、书签 c、屏蔽主播 b、屏蔽分区 ba、观看记录 h、统计 t、分区统计 ar、小时统计 ho、会话 se。
// 字段名保持短键；设置 s、登录信息 a 原样保留，交给整体 gzip 压缩。

const sec = (ms) => Math.floor((Number(ms) || 0) / 1000);
const ms = (seconds) => (Number(seconds) || 0) * 1000;

/// 规范结构 → 精简对象；时间戳压到秒，空引用写 -1。
export function encodeV3(bundle) {
  const platforms = [];
  const platformIndex = new Map();
  const images = [];
  const imageIndex = new Map();
  const devices = [];
  const deviceIndex = new Map();

  const p = (value) => {
    const text = String(value ?? '');
    if (!text) return -1;
    if (!platformIndex.has(text)) {
      platformIndex.set(text, platforms.length);
      platforms.push(text);
    }
    return platformIndex.get(text);
  };
  const img = (value) => {
    const text = String(value ?? '');
    if (!text) return -1;
    if (!imageIndex.has(text)) {
      imageIndex.set(text, images.length);
      images.push(text);
    }
    return imageIndex.get(text);
  };
  const dev = (value, name = '') => {
    const id = String(value ?? '');
    if (!id) return -1;
    const at = deviceIndex.get(id);
    if (at !== undefined) {
      if (name && !devices[at][1]) devices[at][1] = String(name);
      return at;
    }
    deviceIndex.set(id, devices.length);
    devices.push([id, String(name || '')]);
    return devices.length - 1;
  };
  const encodeDaily = (daily) => {
    const rows = [];
    if (!daily || typeof daily !== 'object') return rows;
    for (const [day, bucket] of Object.entries(daily)) {
      if (!bucket || typeof bucket !== 'object') continue;
      const devRows = [];
      if (bucket.dev && typeof bucket.dev === 'object') {
        for (const [id, cell] of Object.entries(bucket.dev)) {
          if (!id || !cell || typeof cell !== 'object') continue;
          const index = dev(id);
          if (index >= 0) {
            devRows.push([index, Number(cell.ms) || 0, Number(cell.visits) || 0]);
          }
        }
      }
      rows.push([day, Number(bucket.ms) || 0, Number(bucket.visits) || 0, devRows]);
    }
    return rows;
  };

  if (bundle.devices && typeof bundle.devices === 'object' && !Array.isArray(bundle.devices)) {
    for (const [id, name] of Object.entries(bundle.devices)) dev(id, name);
  }

  const out = { v: 3, at: Date.parse(bundle.exportedAt || '') || Date.now() };
  if (bundle.settings && typeof bundle.settings === 'object' && !Array.isArray(bundle.settings)) {
    out.s = bundle.settings;
  }
  if (Array.isArray(bundle.follow)) {
    out.f = bundle.follow.map((item) => [
      p(item.platform),
      String(item.roomId ?? ''),
      String(item.userName ?? ''),
      String(item.title ?? ''),
      img(item.face),
      img(item.cover),
      String(item.area ?? ''),
      Array.isArray(item.tags) ? item.tags.map((tag) => String(tag)) : [],
      item.starred ? 1 : 0,
      sec(item.addedAt),
      Number(item.clicks) || 0,
      Number(item.lastVisit) || 0,
    ]);
  }
  if (Array.isArray(bundle.categoryFavorites)) {
    out.c = bundle.categoryFavorites.map((item) => [
      p(item.platform),
      String(item.parentId ?? ''),
      String(item.subId ?? ''),
      String(item.name ?? ''),
      String(item.parentName ?? ''),
      img(item.pic),
      sec(item.addedAt),
    ]);
  }
  if (Array.isArray(bundle.blocked)) {
    // 屏蔽名单只留识别主播所需的字段，不再携带头像与封面 URL。
    out.b = bundle.blocked.map((item) => [
      p(item.platform),
      String(item.name ?? ''),
      String(item.roomId ?? ''),
      sec(item.blockedAt),
    ]);
  }
  if (Array.isArray(bundle.blockedAreas)) {
    out.ba = bundle.blockedAreas.map((item) => [
      p(item.platform),
      String(item.area ?? ''),
      sec(item.blockedAt),
    ]);
  }
  if (Array.isArray(bundle.history)) {
    out.h = bundle.history.map((item) => [
      p(item.platform),
      String(item.roomId ?? ''),
      String(item.userName ?? ''),
      String(item.title ?? ''),
      img(item.face),
      String(item.area ?? ''),
      dev(item.device),
      sec(item.updatedAt),
      img(item.avatar),
    ]);
  }
  if (Array.isArray(bundle.search)) {
    out.q = bundle.search.map((item) => String(item));
  }
  if (bundle.stats && typeof bundle.stats === 'object' && bundle.stats.rooms && typeof bundle.stats.rooms === 'object') {
    const rows = [];
    for (const [key, entry] of Object.entries(bundle.stats.rooms)) {
      if (!entry || typeof entry !== 'object') continue;
      const platform = String(entry.platform || key.split(':')[0] || '');
      const roomId = String(entry.room_id ?? key.slice(platform.length + 1) ?? '');
      if (!platform || !roomId) continue;
      rows.push([
        p(platform),
        roomId,
        String(entry.user_name || ''),
        img(entry.cover),
        Number(entry.total_ms) || 0,
        Number(entry.visits) || 0,
        sec(entry.last_at),
        encodeDaily(entry.daily),
        img(entry.avatar),
        String(entry.area || ''),
      ]);
    }
    out.t = rows;
  }
  if (bundle.stats && typeof bundle.stats === 'object' && bundle.stats.areas && typeof bundle.stats.areas === 'object') {
    const rows = [];
    for (const [key, entry] of Object.entries(bundle.stats.areas)) {
      if (!entry || typeof entry !== 'object') continue;
      const platform = String(entry.platform || key.split(':')[0] || '');
      const area = String(entry.area ?? key.slice(platform.length + 1) ?? '');
      if (!platform || !area) continue;
      rows.push([
        p(platform),
        area,
        Number(entry.total_ms) || 0,
        Number(entry.visits) || 0,
        sec(entry.last_at),
        encodeDaily(entry.daily),
      ]);
    }
    out.ar = rows;
  }
  if (bundle.stats && typeof bundle.stats === 'object' && Array.isArray(bundle.stats.hourly)) {
    out.ho = bundle.stats.hourly.map((item) => [
      p(item.platform),
      String(item.room_id ?? ''),
      String(item.day ?? ''),
      Number(item.hour) || 0,
      dev(item.device),
      Number(item.ms) || 0,
      Number(item.visits) || 0,
    ]);
  }
  if (bundle.stats && typeof bundle.stats === 'object' && Array.isArray(bundle.stats.sessions)) {
    // started_at 是会话主键的一部分，保留毫秒精度，避免两端合并时产生重复会话。
    out.se = bundle.stats.sessions.map((item) => [
      p(item.platform),
      String(item.room_id ?? ''),
      dev(item.device),
      Number(item.started_at) || 0,
      Number(item.ms) || 0,
      String(item.area ?? ''),
    ]);
  }
  if (bundle.accounts && typeof bundle.accounts === 'object' && !Array.isArray(bundle.accounts)) {
    out.a = bundle.accounts;
  }
  out.p = platforms;
  out.u = images;
  out.i = devices;
  return out;
}

/// 精简对象 → 规范结构；缺字段时保持缺省，由导入逻辑决定是否动本机。
export function decodeV3(wire) {
  const platforms = Array.isArray(wire.p) ? wire.p : [];
  const images = Array.isArray(wire.u) ? wire.u : [];
  const deviceRows = Array.isArray(wire.i) ? wire.i : [];
  const platformOf = (index) => {
    const at = Number(index);
    return Number.isInteger(at) && at >= 0 ? String(platforms[at] ?? '') : '';
  };
  const imageOf = (index) => {
    const at = Number(index);
    return Number.isInteger(at) && at >= 0 ? String(images[at] ?? '') : '';
  };
  const deviceOf = (index) => {
    const at = Number(index);
    const row = Number.isInteger(at) && at >= 0 ? deviceRows[at] : null;
    return Array.isArray(row) ? String(row[0] ?? '') : '';
  };
  const decodeDaily = (rows) => {
    const daily = {};
    if (!Array.isArray(rows)) return daily;
    for (const bucket of rows) {
      if (!Array.isArray(bucket)) continue;
      const day = String(bucket[0] ?? '');
      if (!day) continue;
      const dev = {};
      if (Array.isArray(bucket[3])) {
        for (const cell of bucket[3]) {
          if (!Array.isArray(cell)) continue;
          const id = deviceOf(cell[0]);
          if (!id) continue;
          dev[id] = { ms: Number(cell[1]) || 0, visits: Number(cell[2]) || 0 };
        }
      }
      daily[day] = { ms: Number(bucket[1]) || 0, visits: Number(bucket[2]) || 0, dev };
    }
    return daily;
  };

  const out = {
    version: 3,
    exportedAt: Number(wire.at) ? new Date(Number(wire.at)).toISOString() : '',
    devices: {},
  };
  for (const row of deviceRows) {
    if (Array.isArray(row) && row[0] && row[1]) out.devices[String(row[0])] = String(row[1]);
  }
  if (wire.s && typeof wire.s === 'object' && !Array.isArray(wire.s)) out.settings = wire.s;
  if (Array.isArray(wire.f)) {
    out.follow = wire.f
      .filter(Array.isArray)
      .map((row) => ({
        platform: platformOf(row[0]),
        roomId: String(row[1] ?? ''),
        userName: String(row[2] ?? ''),
        title: String(row[3] ?? ''),
        face: imageOf(row[4]),
        cover: imageOf(row[5]),
        area: String(row[6] ?? ''),
        tags: Array.isArray(row[7]) ? row[7].map(String) : [],
        starred: Boolean(row[8]),
        addedAt: ms(row[9]),
        clicks: Number(row[10]) || 0,
        lastVisit: Number(row[11]) || 0,
      }));
  }
  if (Array.isArray(wire.c)) {
    out.categoryFavorites = wire.c
      .filter(Array.isArray)
      .map((row) => ({
        platform: platformOf(row[0]),
        parentId: String(row[1] ?? ''),
        subId: String(row[2] ?? ''),
        name: String(row[3] ?? ''),
        parentName: String(row[4] ?? ''),
        pic: imageOf(row[5]),
        addedAt: ms(row[6]),
      }));
  }
  if (Array.isArray(wire.b)) {
    out.blocked = wire.b
      .filter(Array.isArray)
      .map((row) => ({
        platform: platformOf(row[0]),
        name: String(row[1] ?? ''),
        roomId: String(row[2] ?? ''),
        blockedAt: ms(row[3]),
      }));
  }
  if (Array.isArray(wire.ba)) {
    out.blockedAreas = wire.ba
      .filter(Array.isArray)
      .map((row) => ({
        platform: platformOf(row[0]),
        area: String(row[1] ?? ''),
        blockedAt: ms(row[2]),
      }));
  }
  if (Array.isArray(wire.h)) {
    out.history = wire.h
      .filter(Array.isArray)
      .map((row) => ({
        platform: platformOf(row[0]),
        roomId: String(row[1] ?? ''),
        userName: String(row[2] ?? ''),
        title: String(row[3] ?? ''),
        face: imageOf(row[4]),
        area: String(row[5] ?? ''),
        device: deviceOf(row[6]),
        updatedAt: ms(row[7]),
        avatar: imageOf(row[8]),
      }));
  }
  if (Array.isArray(wire.q)) out.search = wire.q.map((item) => String(item));
  if (Array.isArray(wire.t)) {
    const rooms = {};
    for (const row of wire.t) {
      if (!Array.isArray(row)) continue;
      const platform = platformOf(row[0]);
      const roomId = String(row[1] ?? '');
      if (!platform || !roomId) continue;
      rooms[`${platform}:${roomId}`] = {
        platform,
        room_id: roomId,
        user_name: String(row[2] ?? ''),
        cover: imageOf(row[3]),
        total_ms: Number(row[4]) || 0,
        visits: Number(row[5]) || 0,
        last_at: ms(row[6]),
        daily: decodeDaily(row[7]),
        avatar: imageOf(row[8]),
        area: String(row[9] ?? ''),
      };
    }
    const stats = { v: 3, rooms };
    // 旧包没有分区、小时、会话这三段，缺省不写，合并时不覆盖本机对应表。
    if (Array.isArray(wire.ar)) {
      const areas = {};
      for (const row of wire.ar) {
        if (!Array.isArray(row)) continue;
        const platform = platformOf(row[0]);
        const area = String(row[1] ?? '');
        if (!platform || !area) continue;
        areas[`${platform}:${area}`] = {
          platform,
          area,
          total_ms: Number(row[2]) || 0,
          visits: Number(row[3]) || 0,
          last_at: ms(row[4]),
          daily: decodeDaily(row[5]),
        };
      }
      stats.areas = areas;
    }
    if (Array.isArray(wire.ho)) {
      stats.hourly = [];
      for (const row of wire.ho) {
        if (!Array.isArray(row)) continue;
        const platform = platformOf(row[0]);
        const roomId = String(row[1] ?? '');
        const day = String(row[2] ?? '');
        const hour = Number(row[3]);
        const device = deviceOf(row[4]);
        if (!platform || !roomId || !day || !device) continue;
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
        stats.hourly.push({
          platform,
          room_id: roomId,
          day,
          hour,
          device,
          ms: Number(row[5]) || 0,
          visits: Number(row[6]) || 0,
        });
      }
    }
    if (Array.isArray(wire.se)) {
      stats.sessions = [];
      for (const row of wire.se) {
        if (!Array.isArray(row)) continue;
        const platform = platformOf(row[0]);
        const roomId = String(row[1] ?? '');
        const device = deviceOf(row[2]);
        if (!platform || !roomId || !device) continue;
        stats.sessions.push({
          platform,
          room_id: roomId,
          device,
          started_at: Number(row[3]) || 0,
          ms: Number(row[4]) || 0,
          area: String(row[5] ?? ''),
        });
      }
    }
    out.stats = stats;
  }
  if (wire.a && typeof wire.a === 'object' && !Array.isArray(wire.a)) out.accounts = wire.a;
  return out;
}
