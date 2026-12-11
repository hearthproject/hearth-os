import { Blocks, CalendarClock, FileCheck2, Library, Link2, MessageCircle, Settings2, type LucideIcon } from "lucide-react";

type NavPlacement = "main" | "footer";

export interface NavItem {
  id: string;
  label: string;
  path: string;
  icon: LucideIcon;
  placement: NavPlacement;
  end?: boolean;
  keywords: string[];
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: "chat",
    label: "聊天",
    path: "/",
    icon: MessageCircle,
    placement: "main",
    end: true,
    keywords: ["聊天", "对话", "chat", "conversation"]
  },
  {
    id: "library",
    label: "资料库",
    path: "/library",
    icon: Library,
    placement: "main",
    keywords: [
      "资料",
      "文件",
      "文件系统",
      "技能",
      "搜索",
      "library",
      "knowledge",
      "交接",
      "handoff",
      "context",
      "上下文",
      "记忆",
      "偏好",
      "档案",
      "项目档案",
      "工作方式",
      "memory",
      "preference",
      "dossier"
    ]
  },
  {
    id: "schedules",
    label: "定时任务",
    path: "/schedules",
    icon: CalendarClock,
    placement: "main",
    keywords: ["定时", "周期", "schedule"]
  },
  {
    id: "plugins",
    label: "插件中心",
    path: "/plugins",
    icon: Blocks,
    placement: "main",
    keywords: ["插件", "能力", "bundle", "generation", "plugin", "executor", "prompt", "automation"]
  },
  {
    id: "connections",
    label: "连接微信",
    path: "/connections",
    icon: Link2,
    placement: "main",
    keywords: ["微信", "连接", "IM", "wechat", "connection"]
  },
  {
    id: "evidence",
    label: "证据",
    path: "/evidence",
    icon: FileCheck2,
    placement: "footer",
    keywords: ["证据", "评测", "验收", "manifest", "evidence", "report"]
  },
  {
    id: "settings",
    label: "设置",
    path: "/settings",
    icon: Settings2,
    placement: "footer",
    keywords: ["设置", "配置", "诊断", "可观测", "trace", "span", "延迟", "性能", "配额", "settings"]
  }
];

export const MAIN_NAV = NAV_ITEMS.filter((item) => item.placement === "main");
export const FOOTER_NAV = NAV_ITEMS.filter((item) => item.placement === "footer");

export function matchesNavItem(item: NavItem, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [item.label, item.path, ...item.keywords].some((value) => value.toLowerCase().includes(normalized));
}
