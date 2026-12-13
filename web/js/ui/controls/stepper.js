// 步进输入：负步进按钮、可填值输入框与单位、正步进按钮依次排列。

/// `precision` 定小数位，也是输入框的步长（0 表示整数）；值与按钮都夹在 min..max 内。
/// `onChange` 在按钮点击与输入框 change / Enter 时调用，`onSubmit` 只在 Enter 时调用。
/// 返回 `{ el, value, set }`：`value()` 读当前值，`set()` 只改控件不回传。
export function createStepper({
  value = 0,
  min = 0,
  max = 100,
  steps = [-1, 1],
  precision = 0,
  unit = '',
  label = '',
  className = '',
  onChange,
  onSubmit,
} = {}) {
  const el = document.createElement('div');
  el.className = `stepper stepper-input${className ? ` ${className}` : ''}`;
  const factor = 10 ** precision;

  const round = (raw) => {
    const num = Number(raw);
    const safe = Number.isFinite(num) ? num : min;
    return Math.min(max, Math.max(min, Math.round(safe * factor) / factor));
  };

  let last = round(value);

  const field = document.createElement('div');
  field.className = 'stepper-field';
  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'stepper-field-value';
  input.min = String(min);
  input.max = String(max);
  input.step = String(1 / factor);
  input.value = last.toFixed(precision);
  input.setAttribute('aria-label', label || '数值');
  // 带小数的值比两位数宽，按精度留位置。
  if (precision > 0) input.style.width = '42px';
  field.appendChild(input);
  if (unit) {
    const suffix = document.createElement('span');
    suffix.className = 'stepper-unit';
    suffix.textContent = unit;
    field.appendChild(suffix);
  }

  const write = (next) => {
    last = round(next);
    input.value = last.toFixed(precision);
    return last;
  };
  const paint = (next) => {
    const painted = write(next);
    onChange?.(painted);
    return painted;
  };

  /// 输入框为空时退回上一次的确定值。
  const read = () => {
    const raw = input.value.trim();
    return raw === '' ? last : round(raw);
  };

  const makeStep = (step) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stepper-btn wide';
    const text = Number.isInteger(step) ? String(step) : step.toFixed(precision);
    button.textContent = step > 0 ? `+${text}` : text;
    button.title = `${step > 0 ? '增加' : '减少'} ${Math.abs(step)}${unit}`;
    button.addEventListener('click', () => paint(read() + step));
    return button;
  };

  for (const step of steps.filter((item) => item < 0).sort((a, b) => a - b)) el.appendChild(makeStep(step));
  el.appendChild(field);
  for (const step of steps.filter((item) => item > 0).sort((a, b) => a - b)) el.appendChild(makeStep(step));

  input.addEventListener('change', () => paint(read()));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    paint(read());
    onSubmit?.(last);
  });

  return { el, value: () => last, set: write };
}
