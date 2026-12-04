import { describe, expect, it } from "vitest";
import { parseScheduleTrigger, ScheduleTriggerError } from "./schedule-trigger.ts";

describe("schedule trigger parser", () => {
  it("supports several fixed points in one day", () => {
    const parsed = parseScheduleTrigger("每天 09:00、12:30、18:00 汇总当天行业动态");
    expect(parsed.times).toEqual(["09:00", "12:30", "18:00"]);
    expect(parsed.cron).toBe("0 9,18 * * *;30 12 * * *");
  });

  it("reads Chinese numerals and periods", () => {
    expect(parseScheduleTrigger("每个工作日早上九点半检查构建状态").cron).toBe("30 9 * * 1-5");
    expect(parseScheduleTrigger("每天下午三点整理客户跟进").cron).toBe("0 15 * * *");
    expect(parseScheduleTrigger("每天晚上八点总结今日进展").cron).toBe("0 20 * * *");
    expect(parseScheduleTrigger("每天中午十二点提醒我吃饭").cron).toBe("0 12 * * *");
    expect(parseScheduleTrigger("每天凌晨一点同步海外数据").cron).toBe("0 1 * * *");
    expect(parseScheduleTrigger("每晚 9 点整理当天记录").cron).toBe("0 21 * * *");
  });

  it("supports weekday lists and weekends", () => {
    expect(parseScheduleTrigger("每周一、周三、周五 10:00 生成本周周报").cron).toBe("0 10 * * 1,3,5");
    expect(parseScheduleTrigger("每周1、3、5 10:00 生成本周周报").cron).toBe("0 10 * * 1,3,5");
    expect(parseScheduleTrigger("每周一 09:00 处理上周五留下的数据").cron).toBe("0 9 * * 1");
    expect(parseScheduleTrigger("每周末 08:30 整理房间").cron).toBe("30 8 * * 0,6");
    expect(parseScheduleTrigger("每周日 20:00 备份资料").cron).toBe("0 20 * * 0");
  });

  it("supports monthly, hourly and interval triggers", () => {
    expect(parseScheduleTrigger("每月1日 09:00 生成月报").cron).toBe("0 9 1 * *");
    expect(parseScheduleTrigger("每月十五号 18:00 核对账单").cron).toBe("0 18 15 * *");
    expect(parseScheduleTrigger("每小时的第 15 分钟检查队列").cron).toBe("15 * * * *");
    expect(parseScheduleTrigger("每 30 分钟检查一次服务").cron).toBe("*/30 * * * *");
    expect(parseScheduleTrigger("每半小时检查一次服务").cron).toBe("*/30 * * * *");
    expect(parseScheduleTrigger("每2小时巡检一次机房").cron).toBe("0 */2 * * *");
    expect(parseScheduleTrigger("每60分钟同步一次数据").cron).toBe("0 * * * *");
  });

  it("falls back to an obvious period when no clock time is written", () => {
    expect(parseScheduleTrigger("每天早上汇报天气").cron).toBe("0 8 * * *");
    expect(parseScheduleTrigger("每天晚上整理待办").cron).toBe("0 20 * * *");
  });

  it("rejects descriptions without a recurrence or a clock time", () => {
    expect(() => parseScheduleTrigger("09:00 提醒我喝水")).toThrow(ScheduleTriggerError);
    expect(() => parseScheduleTrigger("每天汇总行业新闻")).toThrow(ScheduleTriggerError);
  });
});
