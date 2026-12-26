const extras: [string, RegExp][] = [
  ['加更', /加更|加长|会员专享|会员版|\bplus\b/i],
  ['沉浸', /沉浸/],
  ['抢鲜', /抢[鲜先]|先导|预告|试看|超前/],
  ['花絮', /花絮|幕后|彩蛋|未播|片段|特辑|番外/],
  ['其他', /真心话|访谈|衍生|纯享|精编|精华|回顾|特别篇|直拍|陪看/],
];
const simple = /^(?:第\s*)?(\d{1,4})\s*(?:集|话|回)?$/;
const datePrefix = /^第?((?:19|20)\d\d)(0[1-9]|1[012])(0[1-9]|[12]\d|3[01])期?[\s_-]*(.*)$/;

function category(title: string, variety: boolean) {
  if (!title) return '未标注';
  const match = extras.find(([, pattern]) => pattern.test(title));
  if (match) return match[0];
  if (datePrefix.exec(title)?.[4] === '') return '未标注';
  if (!variety || /正片|期|^[12]\d{7}(?:[-_]\d+|[上中下])|^[上下中]$/.test(title) || simple.test(title)) {
    return '正片';
  }
  return '其他';
}

/** 所有下标沿用原线路顺序，避免筛选后播放、下载和历史记录错位。 */
export function episodeList(titles: string[] | undefined, count: number, typeName = '') {
  const names = Array.from({ length: count }, (_, i) => titles?.[i]?.trim() || '');
  const named = names.some((s, i) => s && Number(simple.exec(s)?.[1]) !== i + 1);
  const variety = /综艺|真人秀|晚会/.test(typeName) || names.some((s) => /期|加更|沉浸|抢鲜/.test(s));
  const labels = names.map((name, i) =>
    name.replace(datePrefix, (_, year, month, day, suffix) =>
      [year + '-' + month + '-' + day, suffix].filter(Boolean).join(' · ')
    ) || '第 ' + (i + 1) + ' 集'
  );
  const groups = names.map((s) => category(s, variety));
  const counts = ['正片', ...extras.map(([label]) => label), '未标注']
    .map((label) => ({ label, count: groups.filter((g) => g === label).length }))
    .filter((item) => item.count > 0);
  const filters = named && counts.length > 1 ? [{ label: '全部', count }, ...counts] : [];
  return { named, names, labels, groups, filters };
}

export function episodeNavigation(list: ReturnType<typeof episodeList>, group: string, current: number) {
  const selected = list.filters.some((item) => item.label === group) ? group : '全部';
  const indices: number[] = [];
  let prev = -1;
  let next = -1;
  list.groups.forEach((label, i) => {
    if (selected !== '全部' && selected !== label) return;
    indices.push(i);
    if (i < current) prev = i;
    if (i > current && next < 0) next = i;
  });
  return { indices, selected, prev, next };
}
