import { describe, expect, it } from 'vitest';
import { isAdultContentItem, isAdultSourceConfig, isAdultTitle, isAdultTypeName } from './adult-filter';
import { filterAdultResults } from './cms-parser';

describe('adult-filter', () => {
  it('detects adult source domains and auto-discovered adult sources like api.11ba', () => {
    expect(isAdultSourceConfig({ name: '自动发现-api.11ba', url: 'https://api.11ba.xyz/api.php/provide/vod' })).toBe(true);
    expect(isAdultSourceConfig({ name: '主力-豪华资源', url: 'https://hhzyapi.com/api.php/provide/vod' })).toBe(false);
  });

  it('detects leaked adult categories such as 独家DMM, 激情口交, 绝美少女', () => {
    expect(isAdultTypeName('独家DMM')).toBe(true);
    expect(isAdultTypeName('激情口交')).toBe(true);
    expect(isAdultTypeName('绝美少女')).toBe(true);
    expect(isAdultTypeName('伦理片')).toBe(true);
    expect(isAdultTypeName('国产动漫')).toBe(false);
    expect(isAdultTypeName('足球')).toBe(false);
    expect(isAdultTypeName('剧情片')).toBe(false);
  });

  it('detects Japanese AV titles & studio codes while avoiding false positives on normal titles', () => {
    expect(isAdultTitle('【神乳3】スタイル抜群18才！敏感乳首のマジメ巨乳娘')).toBe(true);
    expect(isAdultTitle('【神スペック】cmスレンダー美脚のスタイル抜群ギャルに媚薬を飲む')).toBe(true);
    expect(isAdultTitle('SSIS-789 精彩剧情')).toBe(true);
    expect(isAdultTitle('FC2-PPV-3456789')).toBe(true);

    expect(isAdultTitle('神雕侠侣')).toBe(false);
    expect(isAdultTitle('封神第一部：朝歌风云')).toBe(false);
    expect(isAdultTitle('12月11日 26-27赛季NBA常规赛 火箭VS快船')).toBe(false);
  });

  it('filters adult items uniformly in backend filterAdultResults regardless of category disguise', () => {
    const raw = [
      { sourceName: '自动发现-api.11ba', typeName: '其他片', name: '『神・展・開！！』3 偶然見かけた' },
      { sourceName: '未知站', typeName: '独家DMM', name: '普通名字' },
      { sourceName: '未知站', typeName: '动作片', name: '【神乳3】敏感乳首の巨乳娘' },
      { sourceName: '主力-豪华资源', typeName: '动作片', name: '封神第一部' },
    ];
    const filtered = filterAdultResults(raw, true);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.name).toBe('封神第一部');
    expect(isAdultContentItem(raw[0])).toBe(true);
  });
});
