import React, { useCallback, useMemo } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  CircleHelp,
  Home,
  Wrench,
  Info,
  Settings,
  RotateCcw,
  Moon,
  Sun,
} from "lucide-react";
import useThemeStore from "@/store/useThemeStore";
import { AUDIO_EDITOR_ROUTE, ToolNameMap, VIDEO_TRIMMER_ROUTE } from "@/constants/router";
import { HELP_ROUTE } from "@/pages/Help/helpNavigation";
import { motion, AnimatePresence } from "motion/react";
import { Button } from "@/components/ui/button";
import { ThemeTransitionToggle } from "@/components/qiuye-ui/theme-transition-toggle";
import { cn } from "@/lib/utils";
import { ESCAPE_CONFIRM_MS, useToolPageEscape } from "@/pages/Tools/_shared/useToolPageEscape";
import { toast } from "@/utils/toast";

/** Heavy editing pages: Escape goes back only when pressed twice. */
const CONFIRM_ESCAPE = new Set<string>(["/tools/subtitle/studio", AUDIO_EDITOR_ROUTE, VIDEO_TRIMMER_ROUTE]);
const confirmEscape = (pathname: string) => CONFIRM_ESCAPE.has(pathname);

const BottomNavigation: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { isDark, setTheme } = useThemeStore();
  // The activity page is reached from anywhere (title bar, notices, settings): back returns there, or to settings.
  const backToTools = useCallback(() => {
    toast.dismiss("tool-escape");
    if (location.pathname === "/external-agent") {
      if ((window.history.state as { idx?: number } | null)?.idx) navigate(-1);
      else navigate("/setting?tab=external");
      return;
    }
    navigate("/tools");
  }, [navigate, location.pathname]);
  const armEscape = useCallback(() => toast(t("menu.escape_again"), { id: "tool-escape", duration: ESCAPE_CONFIRM_MS, inbox: false }), [t]);
  useToolPageEscape(location.pathname, backToTools, { confirm: confirmEscape, onArm: armEscape });

  const currentToolName = useMemo(() => {
    return ToolNameMap[location.pathname] || "menu.tools";
  }, [location.pathname]);

  // 判断当前是否为主菜单
  const isMainMenu = ["/", "/about", HELP_ROUTE, "/setting", "/tools"].includes(
    location.pathname
  );

  const mainNavItems = [
    { path: "/", icon: Home, label: "menu.home" },
    { path: "/tools", icon: Wrench, label: "menu.tools" },
    { path: HELP_ROUTE, icon: CircleHelp, label: "menu.help" },
    { path: "/about", icon: Info, label: "menu.about" },
    { path: "/setting", icon: Settings, label: "menu.setting" },
  ];

  const springTransition = {
    type: "spring" as const,
    duration: 0.5,
    bounce: 0
  };

  return (
    <div className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full flex justify-center items-center pointer-events-none z-40">
      {/* 底部导航栏 */}
      <AnimatePresence mode="popLayout">
        {isMainMenu ? (
          <motion.div
            key="main-menu"
            initial={{ opacity: 0, y: 68 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 68 }}
            transition={springTransition}
            className="my-2 mx-2 flex gap-1 justify-center flex-nowrap pointer-events-auto backdrop-blur-md bg-card/80 border border-border rounded-full p-1"
          >
            {mainNavItems.map(({ path, icon: Icon, label }) => (
              <Button
                key={path}
                variant="ghost"
                size="default"
                onClick={() => navigate(path)}
                className={cn("gap-2 rounded-full relative hover:bg-transparent dark:hover:bg-transparent text-muted-foreground/70 hover:text-foreground transition-colors", location.pathname === path && "text-foreground")}
              >
                {location.pathname === path && (
                  <motion.div
                    layoutId="nav-highlight"
                    className="absolute inset-0 bg-secondary rounded-full"
                    transition={{
                      type: "spring", duration: 0.5, bounce: 0
                    }}
                  />
                )}
                <Icon className="size-5 relative z-1" />
                <span className="relative z-1">{t(label)}</span>
              </Button>
            ))}
          </motion.div>
        ) : (
          <motion.div
            key="sub-menu"
            initial={{ opacity: 0, y: 68 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 68 }}
            transition={springTransition}
            className="my-2 mx-2 flex gap-1 justify-center flex-nowrap pointer-events-auto backdrop-blur-md bg-card/80 border border-border rounded-full p-1"
          >
            <Button
              variant="ghost"
              size="default"
              onClick={backToTools}
              className="gap-2 rounded-full"
            >
              <RotateCcw className="size-5" />
              {t("menu.back")}
            </Button>
            <Button variant="secondary" size="default" className="gap-2 rounded-full">
              <Wrench className="size-5" />
              {t(currentToolName)}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Dark Mode 快捷切换 */}
      <div className="absolute right-[11px] pointer-events-auto">
        <ThemeTransitionToggle
          variant="outline"
          size="icon"
          isDark={isDark}
          onToggle={(nextDark) => setTheme(nextDark ? "dark" : "light")}
          buttonShape="circle"
          lightIcon={<Sun className="size-5" />}
          darkIcon={<Moon className="size-5" />}
          lightLabel={t("common:kit.theme.to_dark")}
          darkLabel={t("common:kit.theme.to_light")}
          shape="circle"
          className="h-9 w-9 rounded-full dark:bg-background dark:hover:bg-accent"
        />
      </div>
    </div>
  );
};

export default BottomNavigation;
