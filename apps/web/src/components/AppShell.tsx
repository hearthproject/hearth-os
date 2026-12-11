import { useQuery } from "@tanstack/react-query";
import { Command } from "lucide-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { FOOTER_NAV, MAIN_NAV, type NavItem } from "../lib/navigation.ts";
import { PluginNavLink, usePluginNav } from "../lib/plugin-contributions.tsx";
import { prefetchRoute } from "../lib/route-loaders.ts";
import { HearthMark } from "./HearthMark.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { ConversationSidebar } from "./ConversationSidebar.tsx";

export function AppShell() {
  const pluginMainNav = usePluginNav("main");
  const pluginFooterNav = usePluginNav("footer");
  const { pathname } = useLocation();
  const [commandOpen, setCommandOpen] = useState(false);
  const executorsQuery = useQuery({ queryKey: ["executors"], queryFn: api.executors, refetchInterval: 30_000 });
  const executors = executorsQuery.data?.executors ?? [];
  const readyExecutors = executors.filter((executor) => executor.health.canRun);
  const primaryExecutor =
    executors.find((executor) => executor.id === executorsQuery.data?.preferredExecutorId) ??
    readyExecutors.find((executor) => executor.id === "native") ??
    readyExecutors.find((executor) => executor.id === "codex") ??
    readyExecutors[0] ??
    null;
  const chatMode = pathname === "/";
  const connectionIssue =
    executorsQuery.isSuccess && !primaryExecutor
      ? { label: "执行器不可用", to: "/settings" }
      : executorsQuery.isSuccess && primaryExecutor && !primaryExecutor.effectiveModel
        ? { label: "执行器尚未绑定模型", to: "/settings" }
        : null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <HearthMark size={22} />
          <span className="brand-name">Hearth</span>
        </div>

        <button className="command-trigger" onClick={() => setCommandOpen(true)} aria-label="搜索（Ctrl/⌘ + K）">
          <Command size={15} />
          <span>搜索</span>
          <kbd>Ctrl K</kbd>
        </button>

        <nav className="nav" aria-label="主导航">
          {MAIN_NAV.map((item) => (
            <NavRow key={item.id} item={item} />
          ))}
          {pluginMainNav.map((item) => <PluginNavLink key={item.id} item={item} />)}
        </nav>

        <ConversationSidebar />

        {FOOTER_NAV.map((item) => (
          <NavRow key={item.id} item={item} />
        ))}
        {pluginFooterNav.map((item) => <PluginNavLink key={item.id} item={item} />)}

        {connectionIssue && (
          <NavLink to={connectionIssue.to} className="connection-state" data-connection-state="degraded">
            <span className="status-dot offline" />
            <span>{connectionIssue.label}</span>
          </NavLink>
        )}
      </aside>

      <main className="main">
        <div className={`main-body ${chatMode ? "chat-body" : ""}`}>
          <Outlet />
        </div>
      </main>

      <nav className="mobile-nav" aria-label="移动端导航">
        {MAIN_NAV.map((item) => (
          <NavRow key={item.id} item={item} mobile />
        ))}
        {pluginMainNav.map((item) => <PluginNavLink key={`mobile:${item.id}`} item={item} mobile />)}
        <button className="mobile-nav-item" onClick={() => setCommandOpen(true)}>
          <Command size={19} />
          <span>搜索</span>
        </button>
      </nav>
      <CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} />
    </div>
  );
}

function NavRow({ item, mobile = false }: { item: NavItem; mobile?: boolean }) {
  const Icon = item.icon;
  const base = mobile ? "mobile-nav-item" : "nav-item";
  return (
    <NavLink
      to={item.path}
      end={item.end === true}
      onMouseEnter={() => prefetchRoute(item.path)}
      onFocus={() => prefetchRoute(item.path)}
      className={({ isActive: active }) => (active ? `${base} active` : base)}
    >
      <Icon size={mobile ? 19 : 18} />
      <span className={mobile ? undefined : "nav-label"}>{item.label}</span>
    </NavLink>
  );
}
