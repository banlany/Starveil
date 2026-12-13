// 设置行的构建：按 config.type 生成开关、单选组、滑块、下拉、字体、操作与颜色块。
import { SKINS, accentForMode, applySkin, bindActionRow, confirmDialog, currentAccentValue, currentSkin, escapeHtml, fontLabelOf, formatOverride, getSetting, icon, listFonts, normalizeHex, openFontPicker, openMenu, promptDialog, createRadioGroup, setAccent, setOverride, setSetting, skinAccentValue, skinAccents, skinModes, createSwitchRow, showToast } from './shared.js';
import { createStepper } from '../../ui/controls/index.js';
import { REPEAT_KEYS, applyRepeatSwitch } from '../../danmaku/repeat.js';
/// 当前生效的明暗档，读 <html data-theme>。
function currentMode() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/// 覆盖项初值：阶梯变量的值是 calc() 文本，借探针元素取浏览器算出的长度或时长。
let overrideProbe = null;

function computedOverrideValue(item) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(item.key).trim();
  const direct = Number.parseFloat(raw);
  if (Number.isFinite(direct)) return direct;
  if (!overrideProbe) {
    overrideProbe = document.createElement('div');
    document.body.appendChild(overrideProbe);
  }
  overrideProbe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  const prop = item.unit === 's' ? 'transitionDuration' : 'width';
  overrideProbe.style[prop] = `var(${item.key})`;
  const value = Number.parseFloat(getComputedStyle(overrideProbe)[prop]);
  return Number.isFinite(value) ? value : item.min;
}

export function buildRow(config, repaint, ctx) {
  if (config.type === 'skin') {
    // 皮肤清单来自 js/theme/registry.js，这里不维护第二份。
    const active = currentSkin().id;
    const options = SKINS.map((skin) => {
      // 色点：每套皮肤显示它自己记着的主题色，没选过就是这套皮肤的默认色。
      const modes = skinModes(skin.id);
      const dot = accentForMode(skin.id, skinAccentValue(skin.id), currentMode());
      const scope = skin.base ? `皮肤包 · 基底 ${skin.base} · ` : '';
      const mode = modes.length > 1 ? '深色 / 浅色' : modes[0] === 'light' ? '仅浅色' : '仅深色';
      return {
        label: skin.name,
        desc: skin.desc || '',
        meta: `${scope}${mode}`,
        dot: `<span class="skin-dot" style="background:${escapeHtml(dot)}" aria-hidden="true"></span>`,
        checked: skin.id === active,
        onPick: async () => {
          if (currentSkin().id === skin.id) return;
          await applySkin(skin.id);
          repaint();
        },
      };
    });
    const fragment = createRadioGroup({ title: '当前皮肤', value: currentSkin().name, options });
    if (SKINS.length < 2) {
      const note = document.createElement('p');
      note.className = 'skin-picker-note';
      note.textContent = '更多皮肤还在做。做好之后会直接出现在这里，不用更新这一版。';
      fragment.appendChild(note);
    }
    return fragment;
  }

  if (config.type === 'switch') {
    return createSwitchRow({
      title: config.title,
      desc: config.desc,
      icon: config.icon,
      tag: config.tag,
      checked: Boolean(getSetting(config.key)),
      disabled: Boolean(config.disabled),
      onToggle: async (next) => {
        // 打开前要交代后果的开关：取消就保持原状，也不落盘。
        if (next && config.confirm && !(await confirmDialog(config.confirm))) return false;
        // 重复合并与重复过滤要成对写入，直接 setSetting 会留下两个都开的状态。
        if (REPEAT_KEYS.has(config.key)) applyRepeatSwitch(config.key, next);
        else setSetting(config.key, next);
        config.onChange?.(next);
        if (config.repaint !== false) repaint();
      },
    });
  }

  if (config.type === 'radioGroup') {
    // 皮肤只支持一档时，这一组只做展示：点击会覆盖用户存着的明暗偏好。
    const locked = Boolean(config.lockedValue);
    const current = locked ? config.lockedValue : getSetting(config.key);
    return createRadioGroup({
      title: config.title || '当前取值',
      value: config.options.find((option) => option.value === current)?.label || '',
      locked,
      options: config.options.map((option) => ({
        label: option.label,
        desc: option.desc,
        checked: option.value === current,
        onPick: () => {
          setSetting(config.key, option.value);
          config.onChange?.(option.value);
          repaint();
        },
      })),
    });
  }

  const row = document.createElement('div');
  row.className = 'setting-row';
  const info = document.createElement('div');
  info.className = 'setting-info';
  info.innerHTML = `<div class="setting-title">${config.icon ? `<span class="row-icon">${icon(config.icon, 20)}</span>` : ''}${escapeHtml(config.title)}${config.tag ? `<span class="tag">${escapeHtml(config.tag)}</span>` : ''}</div>${config.desc ? `<div class="setting-desc">${escapeHtml(config.desc)}</div>` : ''}`;
  row.appendChild(info);

  const control = document.createElement('div');
  control.className = 'setting-control';
  row.appendChild(control);

  if (config.type === 'override') {
    const item = config.item;
    const stored = getSetting('appearance.overrides', {})?.[item.key];
    const start = computedOverrideValue(item);
    const wrap = document.createElement('div');
    wrap.className = 'override-control';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'override-slider';
    slider.min = String(item.min);
    slider.max = String(item.max);
    slider.step = String(item.step);
    slider.value = String(stored ? Number.parseFloat(stored) : start);
    slider.setAttribute('aria-label', item.label);
    const value = document.createElement('span');
    value.className = 'override-value';
    value.textContent = stored || formatOverride(item, start);
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'override-reset';
    reset.title = '恢复皮肤默认';
    reset.innerHTML = icon('refresh', 14);
    reset.hidden = !stored;
    slider.addEventListener('input', () => {
      const text = formatOverride(item, Number(slider.value));
      value.textContent = text;
      document.documentElement.style.setProperty(item.key, text);
    });
    slider.addEventListener('change', () => {
      setOverride(item.key, formatOverride(item, Number(slider.value)));
    });
    reset.addEventListener('click', () => setOverride(item.key, null));
    wrap.append(slider, value, reset);
    control.appendChild(wrap);
  } else if (config.type === 'stepInput') {
    control.appendChild(
      createStepper({
        value: getSetting(config.key, config.min ?? 0),
        min: config.min ?? 0,
        max: config.max ?? 100,
        steps: config.steps,
        unit: config.unit,
        label: config.title,
        onChange: (value) => {
          setSetting(config.key, value);
          config.onChange?.(value);
        },
      }).el
    );
  } else if (config.type === 'select') {
    const button = document.createElement('button');
    button.className = 'select-btn';
    if (config.disabled) {
      button.disabled = true;
      row.classList.add('is-disabled');
    }
    const current = getSetting(config.key);
    button.innerHTML = `<span>${escapeHtml(config.valueMap[current] ?? String(current ?? ''))}</span>${icon('chevronDown', 14)}`;
    button.addEventListener('click', () => {
      openMenu(
        button,
        Object.entries(config.valueMap).map(([value, label]) => ({
          label,
          active: String(getSetting(config.key)) === String(value),
          onClick: () => {
            const next = config.numeric ? Number(value) : value;
            setSetting(config.key, next);
            config.onChange?.(next);
            repaint();
          },
        }))
      );
    });
    control.appendChild(button);
  } else if (config.type === 'font') {
    const current = String(getSetting(config.key) || '');
    const button = document.createElement('button');
    button.className = 'select-btn';
    button.innerHTML = `${icon('chevronDown', 14)}`;
    const label = document.createElement('span');
    label.textContent = current || config.followLabel || '跟随默认';
    // 当前值按字体自身字形显示；显示名（中文名）在清单到达后补上。
    if (current) {
      label.style.fontFamily = `"${current}"`;
      fontLabelOf(current, config.followLabel).then((text) => {
        label.textContent = text;
      });
    }
    button.prepend(label);
    button.addEventListener('click', () => {
      openFontPicker({
        current,
        followLabel: config.followLabel,
        onPick: (name) => {
          setSetting(config.key, name);
          config.onChange?.(name);
          repaint();
        },
      });
    });
    control.appendChild(button);
    // 读不到系统字体清单的平台（非 Windows、安卓）整行不出现；组里没有别的行时连组名一起摘掉。
    listFonts().then((fonts) => {
      if (fonts.length) return;
      const group = row.closest('.settings-group');
      row.remove();
      if (!group || group.children.length) return;
      const label = group.previousElementSibling;
      group.remove();
      if (label?.classList.contains('settings-group-label')) label.remove();
    });
  } else if (config.type === 'action') {
    let value = null;
    if (config.value) {
      value = document.createElement('span');
      value.className = 'value-text';
      value.textContent = config.value;
    }
    bindActionRow(row, control, config, ctx, repaint, value);
  } else if (config.type === 'info') {
    const value = document.createElement('span');
    value.className = 'value-text';
    value.textContent = config.value ?? '';
    // 超长值会被省略号截断，悬停时给出全文。
    value.title = config.value ?? '';
    control.appendChild(value);
  } else if (config.type === 'colors') {
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    // 预设色来自当前皮肤 registry，第一项为默认色。
    const accents = skinAccents(currentSkin().id);
    const fallback = accents[0].color;
    const current = String(currentAccentValue()).toLowerCase();
    for (const accent of accents) {
      const isDefault = accent.color.toLowerCase() === fallback.toLowerCase();
      const swatch = document.createElement('button');
      swatch.className = `swatch${current === accent.color.toLowerCase() ? ' active' : ''}`;
      // 色块按当前明暗档换算后显示。
      swatch.style.background = accentForMode(currentSkin().id, accent.color, currentMode());
      swatch.title = isDefault ? `${accent.name}（这套皮肤的默认色）` : accent.name;
      swatch.setAttribute('aria-label', accent.name);
      swatch.addEventListener('click', () => {
        setAccent(accent.color, isDefault);
        repaint();
      });
      swatches.appendChild(swatch);
    }
    // 自定义色写入当前皮肤的自选主题色。
    const custom = !accents.some((accent) => accent.color.toLowerCase() === current);
    const picker = document.createElement('button');
    picker.className = `swatch swatch-custom${custom ? ' active' : ''}`;
    picker.title = custom ? `自定义：${current}` : '自定义颜色';
    if (custom) picker.style.background = current;
    picker.insertAdjacentHTML('beforeend', icon('plus', 14));
    picker.addEventListener('click', async () => {
      const input = await promptDialog({
        title: '自定义主题色',
        text: '输入十六进制色值，例如 #7C4DFF（也可以不写 #）',
        placeholder: '#7C4DFF',
        value: custom ? current : '',
      });
      if (input === null) return;
      const color = normalizeHex(input);
      if (!color) {
        showToast('色值格式不对，需要 3 位或 6 位十六进制，比如 #7C4DFF');
        return;
      }
      setAccent(color);
      repaint();
    });
    swatches.appendChild(picker);
    return swatches;
  } else if (config.type === 'note') {
    row.classList.add('stack');
    const note = document.createElement('div');
    note.className = 'setting-desc';
    note.style.marginTop = '2px';
    note.textContent = config.desc;
    info.appendChild(note);
  }

  return row;
}
