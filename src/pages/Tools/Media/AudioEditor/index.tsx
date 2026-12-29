import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, FolderOpen, LoaderCircle } from "lucide-react";
import type { Project } from "@/audio-editor/contract";
import type { Recent } from "@/media-editing/contract";
import { formatTime, initialEdit } from "@/audio-editor/timeline";
import { Button } from "@/components/ui/button";
import { showToast } from "@/utils/toast";
import { TOOL_META } from "../../_shared/toolMeta";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { useToolFileDropTarget } from "../../_shared/ui/ToolFileDropScope";
import { ToolFilePickerSurface } from "../../_shared/ui/ToolFilePickerSurface";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { Arrive } from "../_shared/controls";
import { ExportResults } from "../_shared/ExportResults";
import { ExportJump } from "../_shared/ExportJump";
import { relinkExportScope } from "../_shared/ExportScopeNotice";
import { RecentButton, RecentPanel, useRecentEdits } from "../_shared/RecentEdits";
import { UnsupportedTool } from "../_shared/UnsupportedTool";
import { Workspace } from "./Workspace";

export default function AudioEditor() {
  const { t } = useTranslation("recorder");
  const api = typeof window !== "undefined" ? window.audioEditor : undefined;
  const [project, setProject] = useState<Project | null>(null);
  const [choose, setChoose] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!api?.supported);

  useEffect(() => {
    if (!api?.supported) return;
    let live = true;
    api.resume().then(value => {
      if (!live) return;
      if (value === "missing") setMissing(true);
      else setProject(value);
    }).catch(() => { if (live) setMissing(true); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api]);

  async function open(file?: File, relink = false) {
    if (!api || busy || loading) return;
    setLoading(true);
    try {
      const value = file ? await api.drop(file) : await api.pick(relink);
      if (value) {
        if (relink && project) relinkExportScope("audio", project.id, value.id);
        setProject(value);
        setChoose(false);
        setMissing(false);
      }
    } catch { showToast(relink ? t("editor.wrong") : t("editor.openError"), "error"); }
    finally { setLoading(false); }
  }
  const edits = useRecentEdits(api, project?.id);
  async function reopen({ key, missing: relink }: Recent) {
    if (!api || busy || loading) return;
    setLoading(true);
    try {
      const value = await api.reopen({ key, relink });
      if (value) { setProject(value); setChoose(false); setMissing(false); }
    } catch {
      showToast(t(relink ? "editor.wrong" : "editor.reopen_error"), "error");
      edits.lost(key);
    } finally { setLoading(false); }
  }
  const { dropProps, dragging } = useToolFileDropTarget({
    pageWide: true, label: t("editor.drop"), disabled: !api?.supported || busy || loading,
    onDrop: e => {
      if (e.dataTransfer.files.length !== 1) { showToast(t("editor.single"), "error"); return; }
      void open(e.dataTransfer.files[0]);
    },
  });
  const track = project?.tracks.find(item => item.index === project.track);
  const header = <ToolPageHeader meta={TOOL_META.audioEditor} title={t("editor.title")} description={t("editor.description")}
    right={api?.supported ? <>
      <ExportResults api={api} tool="audio" />
      {project && <>
      <RecentButton edits={edits} icon={<AudioLines />} disabled={busy || loading} open={item => void reopen(item)} />
      <ExportJump disabled={loading || choose || !project.edit} />
      <Button size="sm" variant="outline" data-testid="editor-open" disabled={busy || loading} onClick={() => void open()}>
        {loading ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}{t("editor.open")}
      </Button>
      </>}
    </> : null} />;
  return <div data-testid="audio-editor" {...dropProps}>
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      {!api?.supported ? <UnsupportedTool /> : !project ? <>
        {missing && <div className="flex flex-wrap items-center gap-3 text-sm" role="alert">
          {t("editor.missing")}<Button variant="outline" size="sm" data-testid="editor-relink" disabled={loading} onClick={() => void open(undefined, true)}>{t("editor.relink")}</Button>
        </div>}
        <ToolFilePickerSurface layout="stacked" className="py-14" data-testid="editor-picker" title={t("editor.drop")}
          description={t("editor.types")} icon={<AudioLines />} actionLabel={loading ? t("editor.loading") : t("editor.open")}
          disabled={loading} dragging={dragging} onSelect={() => void open()} />
        <RecentPanel edits={edits} icon={<AudioLines />} disabled={loading} open={item => void reopen(item)} />
      </> : choose || !project.edit || !track ?
        <Arrive key="tracks"><ToolPanel title={project.name} icon={AudioLines} bodyClassName="flex flex-col gap-2 p-4">
          <p className="text-sm text-muted-foreground">{t("editor.pickTrack")}</p>
          {project.tracks.map((item, i) => <Button variant="outline" key={item.index} data-testid="editor-track" className="justify-start"
            onClick={() => {
              setProject({ ...project, track: item.index, edit: track === item ? project.edit : initialEdit(item.frames) });
              setChoose(false);
            }}>
            <AudioLines /><span className="truncate">{i + 1} · {item.label}</span><span className="ml-auto">{formatTime(item.frames)}</span>
          </Button>)}
        </ToolPanel></Arrive> :
        <Arrive key={project.id + track.index}><Workspace project={project} track={track} busy={busy} setBusy={setBusy} relink={() => void open(undefined, true)}
          chooseTrack={(edit, directory, captions) => { setProject({ ...project, edit, directory, captions }); setChoose(true); }} /></Arrive>}
    </ToolDetailLayout>
  </div>;
}
