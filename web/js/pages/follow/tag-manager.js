// 标签管理：标签表、添加关注到标签、合并与重命名。
// host：{ list() 取当前关注, reload() 重读数据并重画本页 }
import { allFollowTags, followTagsOf, updateFollow } from '../../data/store/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';
import { confirmDialog, escapeHtml, openMenu, openModal, promptDialog, showToast } from '../../ui/components/index.js';
import { addTag, deleteTag, mergeTag, renameTag, roomKeyOf } from './tag-store.js';

/// 把关注多选地归到某个标签：勾选即属于，取消即移除。
export function openTagPicker(tag, host) {
  const body = document.createElement('div');
  body.className = 'tag-picker';
  body.innerHTML = `
    <input class="tag-picker-search" type="text" autocomplete="off" placeholder="搜索主播昵称" />
    <div class="tag-picker-list"></div>`;
  const input = body.querySelector('.tag-picker-search');
  const list = body.querySelector('.tag-picker-list');
  const follows = host.list();
  const selected = new Set(follows.filter((item) => followTagsOf(item).includes(tag)).map(roomKeyOf));
  let keyword = '';

  function paint() {
    list.replaceChildren();
    for (const item of follows) {
      const name = item.user_name || '未知主播';
      if (keyword && !name.toLowerCase().includes(keyword)) continue;
      const row = document.createElement('label');
      row.className = 'tag-picker-row';
      row.innerHTML = `
        <input type="checkbox"${selected.has(roomKeyOf(item)) ? ' checked' : ''} />
        <span class="tag-picker-name">${escapeHtml(name)}</span>
        <span class="tag-picker-platform">${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</span>`;
      row.querySelector('input').addEventListener('change', (event) => {
        if (event.target.checked) selected.add(roomKeyOf(item));
        else selected.delete(roomKeyOf(item));
      });
      list.appendChild(row);
    }
    if (!list.children.length) {
      const empty = document.createElement('p');
      empty.className = 'tag-picker-empty';
      empty.textContent = follows.length ? '没有匹配的主播' : '还没有关注的主播';
      list.appendChild(empty);
    }
  }

  input.addEventListener('input', () => {
    keyword = String(input.value || '').trim().toLowerCase();
    paint();
  });
  paint();
  openModal({
    title: `添加关注到「${tag}」`,
    subtitle: '勾选的主播归到这个标签，也可以同时属于其他标签',
    width: 430,
    body,
    actions: [
      { label: '取消' },
      {
        label: '保存',
        kind: 'primary',
        onClick: () => {
          for (const item of follows) {
            const tagsOfItem = followTagsOf(item);
            const has = tagsOfItem.includes(tag);
            const want = selected.has(roomKeyOf(item));
            if (has === want) continue;
            updateFollow(item.platform, item.room_id, {
              tags: want ? [...tagsOfItem, tag] : tagsOfItem.filter((name) => name !== tag),
            });
          }
          host.reload();
          host.after?.();
          showToast('标签已更新', 'success');
        },
      },
    ],
  });
}

/// 给单个关注设置标签：勾选即属于，取消勾选即移除；可现场新建标签。
export function openFollowTagPicker(item, host) {
  const selected = new Set(followTagsOf(item));
  const body = document.createElement('div');
  body.className = 'tag-picker';
  const list = document.createElement('div');
  list.className = 'tag-picker-list';
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tag-manager-add';
  add.innerHTML = `${icon('plus', 18)}<span>新建标签</span>`;
  body.append(list, add);

  function paint() {
    list.replaceChildren();
    const tags = allFollowTags();
    for (const tag of tags) {
      const row = document.createElement('label');
      row.className = 'tag-picker-row';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = selected.has(tag);
      input.addEventListener('change', () => {
        if (input.checked) selected.add(tag);
        else selected.delete(tag);
      });
      const name = document.createElement('span');
      name.className = 'tag-picker-name';
      name.textContent = tag;
      row.append(input, name);
      list.appendChild(row);
    }
    if (!tags.length) {
      const empty = document.createElement('p');
      empty.className = 'tag-picker-empty';
      empty.textContent = '还没有标签，先新建一个。';
      list.appendChild(empty);
    }
  }

  add.addEventListener('click', async () => {
    const name = await promptDialog({
      title: '新建标签',
      text: '新标签会加入标签表，并勾选到当前主播。',
      placeholder: '例如：游戏、歌势、朋友',
      value: '',
    });
    if (name === null) return;
    if (!addTag(name)) {
      showToast('标签名不能为空或已存在', 'error');
      return;
    }
    selected.add(String(name).trim());
    paint();
  });
  paint();
  openModal({
    title: '设置标签',
    subtitle: item.user_name || '未知主播',
    width: 400,
    body,
    actions: [
      { label: '取消' },
      {
        label: '保存',
        kind: 'primary',
        onClick: () => {
          updateFollow(item.platform, item.room_id, {
            tags: allFollowTags().filter((tag) => selected.has(tag)),
          });
          host.reload?.();
          showToast('标签已更新', 'success');
        },
      },
    ],
  });
}

/// 合并：把当前标签的所有主播并到另一个标签，当前标签随之消失。
export function openTagMerge(from, others, host) {
  const body = document.createElement('div');
  body.className = 'tag-picker';
  const modal = openModal({ title: `把「${from}」合并到…`, width: 380, body });
  for (const name of others) {
    const row = document.createElement('button');
    row.className = 'tag-picker-row tag-picker-option';
    row.innerHTML = `<span class="tag-picker-name">${escapeHtml(name)}</span>
      <span class="tag-picker-platform">${host.list().filter((item) => followTagsOf(item).includes(name)).length} 个关注</span>`;
    row.addEventListener('click', () => {
      mergeTag(from, name);
      host.reload();
      host.after?.();
      modal.close();
      showToast(`已合并到「${name}」`, 'success');
    });
    body.appendChild(row);
  }
}

export function openTagManager(host) {
  const body = document.createElement('div');
  body.className = 'tag-manager';
  openModal({ title: '标签管理', subtitle: '一个主播可以同时属于多个标签', width: 480, body });

  function paint() {
    body.replaceChildren();
    const tags = allFollowTags();
    const follows = host.list();
    const picker = (tag) => openTagPicker(tag, { ...host, after: paint });

    const add = document.createElement('button');
    add.className = 'tag-manager-add';
    add.innerHTML = `${icon('plus', 18)}<span>添加标签</span>`;
    add.addEventListener('click', async () => {
      const name = await promptDialog({
        title: '添加标签',
        text: '给关注的主播建一个分组，同一主播可以归到多个标签。',
        placeholder: '例如：游戏、歌势、朋友',
        value: '',
      });
      if (name === null) return;
      if (!addTag(name)) {
        showToast('标签名不能为空或已存在', 'error');
        return;
      }
      host.reload();
      paint();
    });
    body.appendChild(add);

    if (!tags.length) {
      const empty = document.createElement('p');
      empty.className = 'tag-manager-empty';
      empty.textContent = '还没有标签，先添加一个。';
      body.appendChild(empty);
      return;
    }

    for (const tag of tags) {
      const count = follows.filter((item) => followTagsOf(item).includes(tag)).length;
      const row = document.createElement('div');
      row.className = 'tag-manager-row';
      row.innerHTML = `
        <span class="tag-manager-icon">${icon('tag', 17)}</span>
        <span class="tag-manager-text"><b>${escapeHtml(tag)}</b><span>${count} 个关注</span></span>
        <button class="icon-btn tag-manager-more" title="更多">${icon('more', 18)}</button>`;
      row.querySelector('.tag-manager-more').addEventListener('click', (event) => {
        event.stopPropagation();
        const others = tags.filter((name) => name !== tag);
        const items = [
          { label: '添加关注', icon: 'plus', onClick: () => picker(tag) },
          {
            label: '重命名',
            icon: 'tag',
            onClick: async () => {
              const next = await promptDialog({
                title: '重命名标签',
                text: `把「${tag}」改成新的名字。`,
                placeholder: '新标签名',
                value: tag,
              });
              if (next === null) return;
              if (!renameTag(tag, next)) {
                showToast('新名字不能为空或与原名相同', 'error');
                return;
              }
              host.reload();
              paint();
            },
          },
          {
            label: '合并到其他标签',
            icon: 'route',
            onClick: () => {
              if (!others.length) {
                showToast('没有其他标签可合并');
                return;
              }
              openTagMerge(tag, others, { ...host, after: paint });
            },
          },
          { separator: true },
          {
            label: '删除标签',
            icon: 'close',
            onClick: async () => {
              const ok = await confirmDialog({
                title: '删除标签',
                text: `「${tag}」会从所有主播身上移除，关注本身不受影响。`,
                okLabel: '删除',
                danger: true,
              });
              if (!ok) return;
              deleteTag(tag);
              host.reload();
              paint();
              showToast('已删除标签');
            },
          },
        ];
        openMenu(event.currentTarget, items);
      });
      row.addEventListener('click', () => picker(tag));
      body.appendChild(row);
    }
  }
  paint();
}
