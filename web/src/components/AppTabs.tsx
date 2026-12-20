import { useNavigate } from 'react-router-dom';
import { Button, Icon, MenuContent, MenuItem, MenuRoot, MenuTrigger } from './ui';
import { useWorkspaceTabs } from '../state/tabs';

export function AppTabs() {
  const navigate = useNavigate();
  const tabs = useWorkspaceTabs((s) => s.tabs);
  const activeKey = useWorkspaceTabs((s) => s.activeKey);
  const closeTab = useWorkspaceTabs((s) => s.closeTab);
  const closeOthers = useWorkspaceTabs((s) => s.closeOthers);
  const closeRight = useWorkspaceTabs((s) => s.closeRight);

  if (tabs.length === 0) return null;

  return (
    <div
      className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface)] px-3 py-1.5"
      role="tablist"
      aria-label="已打开页面标签"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.key === activeKey;
          return (
            <div
              key={tab.key}
              role="tab"
              aria-selected={active}
              className={`group inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft,rgba(37,99,235,0.1))] font-medium text-[var(--ink)]'
                  : 'border-transparent text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--ink)]'
              }`}
            >
              <button
                type="button"
                className="cursor-pointer bg-transparent p-0 text-left text-inherit"
                onClick={() => navigate(tab.path)}
              >
                {tab.title}
              </button>
              {!tab.pinned && (
                <button
                  type="button"
                  aria-label={`关闭标签 ${tab.title}`}
                  className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded hover:bg-[var(--line)]"
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = closeTab(tab.key);
                    if (next) navigate(next);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>

      <MenuRoot>
        <MenuTrigger asChild>
          <Button kind="quiet" size="icon" aria-label="标签操作">
            <Icon name="down" size={13} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem
            onSelect={() => {
              const next = closeTab(activeKey);
              if (next) navigate(next);
            }}
          >
            关闭当前标签
          </MenuItem>
          <MenuItem
            onSelect={() => {
              const next = closeOthers(activeKey);
              if (next) navigate(next);
            }}
          >
            关闭其他标签
          </MenuItem>
          <MenuItem
            onSelect={() => {
              const next = closeRight(activeKey);
              if (next) navigate(next);
            }}
          >
            关闭右侧标签
          </MenuItem>
        </MenuContent>
      </MenuRoot>
    </div>
  );
}
