import type { Resource } from "i18next";
import enMaterials from "@/locales/en/materials.json";
import jaMaterials from "@/locales/ja/materials.json";
import zhMaterials from "@/locales/zh/materials.json";
import zhHantMaterials from "@/locales/zh-Hant/materials.json";
import enKnowledge from "@/locales/en/knowledge.json";
import jaKnowledge from "@/locales/ja/knowledge.json";
import zhKnowledge from "@/locales/zh/knowledge.json";
import zhHantKnowledge from "@/locales/zh-Hant/knowledge.json";
import enStudio from "@/locales/en/studio.json";
import jaStudio from "@/locales/ja/studio.json";
import zhStudio from "@/locales/zh/studio.json";
import zhHantStudio from "@/locales/zh-Hant/studio.json";
import enHelp from "@/locales/en/help.json";
import jaHelp from "@/locales/ja/help.json";
import zhHelp from "@/locales/zh/help.json";
import zhHantHelp from "@/locales/zh-Hant/help.json";
import enMedia from "@/locales/en/media.json";
import jaMedia from "@/locales/ja/media.json";
import zhMedia from "@/locales/zh/media.json";
import zhHantMedia from "@/locales/zh-Hant/media.json";
import enRecorder from "@/locales/en/recorder.json";
import enScreen from "@/locales/en/screen.json";
import enRealtime from "@/locales/en/realtime.json";
import jaRecorder from "@/locales/ja/recorder.json";
import jaScreen from "@/locales/ja/screen.json";
import jaRealtime from "@/locales/ja/realtime.json";
import zhRecorder from "@/locales/zh/recorder.json";
import zhScreen from "@/locales/zh/screen.json";
import zhRealtime from "@/locales/zh/realtime.json";
import zhHantRecorder from "@/locales/zh-Hant/recorder.json";
import zhHantScreen from "@/locales/zh-Hant/screen.json";
import zhHantRealtime from "@/locales/zh-Hant/realtime.json";
import { LangEnum } from "@/type/lang";

import enAbout from "@/locales/en/about.json";
import enCommon from "@/locales/en/common.json";
import enHome from "@/locales/en/home.json";
import enSetting from "@/locales/en/setting.json";
import enSubtitle from "@/locales/en/subtitle.json";
import enTools from "@/locales/en/tools.json";
import enRename from "@/locales/en/rename.json";
import enText from "@/locales/en/text.json";

import jaAbout from "@/locales/ja/about.json";
import jaCommon from "@/locales/ja/common.json";
import jaHome from "@/locales/ja/home.json";
import jaSetting from "@/locales/ja/setting.json";
import jaSubtitle from "@/locales/ja/subtitle.json";
import jaTools from "@/locales/ja/tools.json";
import jaRename from "@/locales/ja/rename.json";
import jaText from "@/locales/ja/text.json";

import zhAbout from "@/locales/zh/about.json";
import zhCommon from "@/locales/zh/common.json";
import zhHome from "@/locales/zh/home.json";
import zhSetting from "@/locales/zh/setting.json";
import zhSubtitle from "@/locales/zh/subtitle.json";
import zhTools from "@/locales/zh/tools.json";
import zhRename from "@/locales/zh/rename.json";
import zhText from "@/locales/zh/text.json";

import zhHantAbout from "@/locales/zh-Hant/about.json";
import zhHantCommon from "@/locales/zh-Hant/common.json";
import zhHantHome from "@/locales/zh-Hant/home.json";
import zhHantSetting from "@/locales/zh-Hant/setting.json";
import zhHantSubtitle from "@/locales/zh-Hant/subtitle.json";
import zhHantTools from "@/locales/zh-Hant/tools.json";
import zhHantRename from "@/locales/zh-Hant/rename.json";
import zhHantText from "@/locales/zh-Hant/text.json";

export const resources: Resource = {
  [LangEnum.EN]: {
    materials: enMaterials,
    help: enHelp,
    knowledge: enKnowledge,
    studio: enStudio,
    common: enCommon,
    home: enHome,
    tools: enTools,
    about: enAbout,
    setting: enSetting,
    subtitle: enSubtitle,
    rename: enRename,
    text: enText,
    media: enMedia,
    recorder: enRecorder,
    screen: enScreen,
    realtime: enRealtime,
  },
  [LangEnum.JA]: {
    materials: jaMaterials,
    help: jaHelp,
    knowledge: jaKnowledge,
    studio: jaStudio,
    common: jaCommon,
    home: jaHome,
    tools: jaTools,
    about: jaAbout,
    setting: jaSetting,
    subtitle: jaSubtitle,
    rename: jaRename,
    text: jaText,
    media: jaMedia,
    recorder: jaRecorder,
    screen: jaScreen,
    realtime: jaRealtime,
  },
  [LangEnum.ZH]: {
    materials: zhMaterials,
    help: zhHelp,
    knowledge: zhKnowledge,
    studio: zhStudio,
    common: zhCommon,
    home: zhHome,
    tools: zhTools,
    about: zhAbout,
    setting: zhSetting,
    subtitle: zhSubtitle,
    rename: zhRename,
    text: zhText,
    media: zhMedia,
    recorder: zhRecorder,
    screen: zhScreen,
    realtime: zhRealtime,
  },
  [LangEnum.ZH_HANT]: {
    materials: zhHantMaterials,
    help: zhHantHelp,
    knowledge: zhHantKnowledge,
    studio: zhHantStudio,
    common: zhHantCommon,
    home: zhHantHome,
    tools: zhHantTools,
    about: zhHantAbout,
    setting: zhHantSetting,
    subtitle: zhHantSubtitle,
    rename: zhHantRename,
    text: zhHantText,
    media: zhHantMedia,
    recorder: zhHantRecorder,
    screen: zhHantScreen,
    realtime: zhHantRealtime,
  },
};
