// 多选值归整：数组原样用（去掉「全部」），单值当一项，空值与「全部」都落成空集。
export function asList(value) {
  if (Array.isArray(value)) return value.filter((item) => item !== 'all');
  if (value === undefined || value === null || value === 'all') return [];
  return [value];
}
