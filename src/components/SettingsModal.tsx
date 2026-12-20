import React, { useState } from "react";
import { RotateCcw, Settings, Terminal, X } from "lucide-react";
import { DEFAULT_APP_SETTINGS, type AppSettings } from "../types/protocol";

interface SettingsModalProps {
  settings: AppSettings;
  onUpdate: (next: AppSettings) => void;
  onClose: () => void;
}

type SettingsTabId = "cli";

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: React.ReactNode;
}

const SettingsSection: React.FC<SettingsSectionProps> = ({
  title,
  description,
  children,
}) => (
  <div className="space-y-2.5">
    <div>
      <h4 className="text-xs font-semibold text-[#cdd6f4]">{title}</h4>
      {description && (
        <p className="mt-0.5 text-[11px] leading-relaxed text-[#7f849c]">
          {description}
        </p>
      )}
    </div>
    <div className="space-y-2">{children}</div>
  </div>
);

interface SettingToggleRowProps {
  title: string;
  description: string;
  badges?: Array<{ shortcut: string; label: string }>;
  checked: boolean;
  onToggle: () => void;
}

const SettingToggleRow: React.FC<SettingToggleRowProps> = ({
  title,
  description,
  badges,
  checked,
  onToggle,
}) => (
  <div className="flex items-start justify-between gap-4 rounded-xl border border-white/10 bg-[#11111b]/80 p-3.5 transition hover:border-white/15">
    <div className="min-w-0 flex-1">
      <div className="text-xs font-semibold text-[#cdd6f4]">{title}</div>
      {badges && badges.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {badges.map((b) => (
            <span
              key={`${b.shortcut}-${b.label}`}
              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#1e1e2e] px-1.5 py-0.5 text-[10px] text-[#bac2de]"
            >
              <kbd className="font-mono font-semibold text-[#89b4fa]">
                {b.shortcut}
              </kbd>
              <span className="text-[#6c7086]">→</span>
              <span>{b.label}</span>
            </span>
          ))}
        </div>
      )}
      <p className="mt-1.5 text-[11px] leading-relaxed text-[#7f849c]">
        {description}
      </p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={title}
      onClick={onToggle}
      className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
        checked ? "bg-[#cba6f7]" : "bg-[#45475a]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#11111b] transition-transform ${
          checked ? "translate-x-4.5" : "translate-x-1"
        }`}
      />
    </button>
  </div>
);

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
  { id: "cli", label: "CLI 터미널", icon: <Terminal className="h-3.5 w-3.5" /> },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onUpdate,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>("cli");

  const updateKey = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    onUpdate({ ...settings, [key]: value });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#181825] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#cba6f7]/15 text-[#cba6f7]">
              <Settings className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#cdd6f4]">옵션</h3>
              <p className="text-[11px] text-[#7f849c]">
                CLI · 편의 기능을 한곳에서 설정합니다
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="닫기"
            className="cursor-pointer rounded-lg p-1.5 text-[#a6adc8] hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Category Tabs (extensible for future SFTP/RDP/General tabs) */}
        <div className="flex items-center gap-1 border-b border-white/10 bg-[#11111b]/60 px-4 py-2">
          {SETTINGS_TABS.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-[#cba6f7]/20 text-[#cba6f7]"
                    : "text-[#a6adc8] hover:bg-white/5 hover:text-[#cdd6f4]"
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {activeTab === "cli" && (
            <SettingsSection
              title="키보드 단축키 및 클립보드"
              description="열려 있는 모든 SSH CLI 탭에 즉시 적용됩니다."
            >
              <SettingToggleRow
                title="Ctrl+V 기본 붙여넣기"
                badges={
                  settings.cli_ctrl_v_paste
                    ? [
                        { shortcut: "Ctrl+V", label: "붙여넣기" },
                        { shortcut: "Ctrl+Shift+V", label: "기존 Ctrl+V (^V)" },
                      ]
                    : [
                        { shortcut: "Ctrl+V", label: "기존 Ctrl+V (^V)" },
                        { shortcut: "Ctrl+Shift+V", label: "붙여넣기" },
                      ]
                }
                description="활성화하면 CLI에서 Ctrl+V로 클립보드 내용을 바로 붙여넣고, Ctrl+Shift+V가 기존 Ctrl+V(리터럴 입력 / Vim 블록 선택 등, ^V)로 동작합니다. 비활성화 시 Ctrl+Shift+V가 붙여넣기입니다."
                checked={settings.cli_ctrl_v_paste}
                onToggle={() =>
                  updateKey("cli_ctrl_v_paste", !settings.cli_ctrl_v_paste)
                }
              />

              <SettingToggleRow
                title="텍스트 선택 시 Ctrl+C 복사"
                badges={[
                  { shortcut: "선택됨 Ctrl+C", label: "복사" },
                  { shortcut: "미선택 Ctrl+C", label: "종료 (^C)" },
                ]}
                description="활성화하면 CLI에 드래그하여 하이라이트된 텍스트가 있을 때 Ctrl+C가 종료 시그널(SIGINT) 대신 클립보드 복사로 작동합니다. 선택된 텍스트가 없으면 기존처럼 종료 시그널을 보냅니다."
                checked={settings.cli_smart_ctrl_c}
                onToggle={() =>
                  updateKey("cli_smart_ctrl_c", !settings.cli_smart_ctrl_c)
                }
              />
            </SettingsSection>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#11111b]/60 px-5 py-3">
          <span className="text-[11px] text-[#7f849c]">
            변경사항은 즉시 적용되며 자동 저장됩니다.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onUpdate({ ...DEFAULT_APP_SETTINGS })}
              className="flex cursor-pointer items-center gap-1 rounded-xl border border-white/10 px-3 py-1.5 text-xs text-[#a6adc8] hover:bg-white/5 hover:text-[#cdd6f4]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>기본값 복원</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl bg-[#cba6f7] px-4 py-1.5 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe]"
            >
              닫기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
