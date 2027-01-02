import React from "react";
import { AlertTriangle, Check, Copy, RefreshCw, RotateCcw } from "lucide-react";
import { getCurrentUiLocale, tFor, type I18nKey, type UiLocale } from "../i18n";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

const FALLBACK_COPY: Record<
  UiLocale,
  {
    title: string;
    description: string;
    copyDetails: string;
    copied: string;
    retry: string;
    reload: string;
  }
> = {
  zh: {
    title: "界面渲染发生异常",
    description:
      "当前视图遇到了未预期的渲染错误。您可以尝试恢复，或重新加载界面；未保存的数据不会自动覆写磁盘。",
    copyDetails: "复制错误详情",
    copied: "已复制",
    retry: "重试",
    reload: "重新加载",
  },
  en: {
    title: "Something went wrong",
    description:
      "An unexpected rendering error occurred. You can retry or reload the window; unsaved edits will not overwrite disk files automatically.",
    copyDetails: "Copy Error Details",
    copied: "Copied",
    retry: "Retry",
    reload: "Reload",
  },
};

function resolveSafeLocale(): UiLocale {
  try {
    const loc = getCurrentUiLocale();
    if (loc === "zh" || loc === "en") return loc;
  } catch {
    // Fallback below
  }
  try {
    const docLang =
      typeof document !== "undefined" ? document.documentElement?.lang : "";
    const navLang =
      typeof navigator !== "undefined" ? navigator.language : "";
    const raw = (docLang || navLang || "").trim().toLowerCase();
    if (raw === "zh" || raw.startsWith("zh-") || raw.startsWith("zh_")) {
      return "zh";
    }
    if (raw) return "en";
  } catch {
    // Fallback to zh
  }
  return "zh";
}

function safeTranslate(
  locale: UiLocale,
  key: I18nKey,
  fallbackField: keyof (typeof FALLBACK_COPY)["zh"]
): string {
  try {
    const translated = tFor(locale, key);
    if (translated && translated !== key) return translated;
  } catch {
    // Fallback to static bilingual copy
  }
  return FALLBACK_COPY[locale][fallbackField];
}

/**
 * Top-level render ErrorBoundary placed outside `I18nProvider` so it never
 * depends on React contexts that might themselves throw during rendering.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  private copiedTimer: number | null = null;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: "",
      copied: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({
      error,
      componentStack: info.componentStack ?? "",
    });
    console.error("[TresSheet ErrorBoundary]", error, info.componentStack);
  }

  componentWillUnmount(): void {
    if (this.copiedTimer !== null) {
      window.clearTimeout(this.copiedTimer);
    }
  }

  private buildErrorDetails(): string {
    const { error, componentStack } = this.state;
    const header = error
      ? `${error.name || "Error"}: ${error.message || String(error)}`
      : "Unknown render error";
    const parts = [header];
    if (error?.stack) {
      parts.push(error.stack);
    }
    if (componentStack.trim()) {
      parts.push(`Component Stack:${componentStack}`);
    }
    return parts.join("\n\n");
  }

  private handleCopy = async () => {
    const details = this.buildErrorDetails();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details);
      } else {
        const ta = document.createElement("textarea");
        ta.value = details;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      this.setState({ copied: true });
      if (this.copiedTimer !== null) {
        window.clearTimeout(this.copiedTimer);
      }
      this.copiedTimer = window.setTimeout(() => {
        this.setState({ copied: false });
      }, 2000);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  private handleRetry = () => {
    this.setState({
      hasError: false,
      error: null,
      componentStack: "",
      copied: false,
    });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = resolveSafeLocale();
    const title = safeTranslate(locale, "errorBoundary.title", "title");
    const description = safeTranslate(
      locale,
      "errorBoundary.description",
      "description"
    );
    const copyLabel = this.state.copied
      ? safeTranslate(locale, "errorBoundary.copied", "copied")
      : safeTranslate(locale, "errorBoundary.copyDetails", "copyDetails");
    const retryLabel = safeTranslate(locale, "errorBoundary.retry", "retry");
    const reloadLabel = safeTranslate(locale, "errorBoundary.reload", "reload");
    const details = this.buildErrorDetails();

    return (
      <div className="w-screen h-screen bg-[#18181b] text-[#e4e4e7] flex items-center justify-center p-6 select-text">
        <div className="w-full max-w-xl rounded-lg border border-[#32323a] bg-[#202025] shadow-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2e2e36] bg-[#24242a] flex items-center gap-3">
            <div className="w-8 h-8 rounded-md bg-[#3a2326] border border-[#6e3a40] text-[#f0b4b4] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-[#f4f4f5] truncate">
                {title}
              </h1>
              <p className="text-xs text-[#a1a1aa] mt-0.5 leading-relaxed">
                {description}
              </p>
            </div>
          </div>

          <div className="p-5 flex flex-col gap-4">
            <pre className="max-h-56 overflow-auto rounded-md border border-[#2e2e36] bg-[#161619] p-3 text-[11px] leading-relaxed font-mono text-[#d4d4d8] whitespace-pre-wrap break-all">
              {details}
            </pre>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={this.handleCopy}
                className="px-3 py-1.5 rounded-md border border-[#3a3a44] bg-[#26262c] hover:bg-[#2f2f38] text-xs font-medium text-[#d4d4d8] flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {this.state.copied ? (
                  <Check className="w-3.5 h-3.5 text-[#6ba587]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copyLabel}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="px-3 py-1.5 rounded-md border border-[#3a3a44] bg-[#2a2a31] hover:bg-[#34343d] text-xs font-medium text-[#e4e4e7] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{retryLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={this.handleReload}
                  className="px-3.5 py-1.5 rounded-md bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{reloadLabel}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
