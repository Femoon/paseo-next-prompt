import { defineTranslations } from "@getpaseo/plugin/client";

export const feedback = defineTranslations({
  resources: {
    en: {
      effect: "Prediction effect", caption: "Waiting text", preview: "Preview", placeholder: "Message…",
      none: "None", spectrum: "Color wave", comet: "Comet", orbit: "Twin lights",
      pulse: "Breathing glow", sweep: "Perimeter sweep", toolbar: "Status indicator",
      hidden: "Hidden", predicting: "Predicting", sentence: "Predicting your next sentence",
      generating: "Generating an input suggestion", preparing: "Preparing your next suggestion",
      guess: "You might ask", next: "Considering the next step", complete: "Completing your next sentence",
    },
    "zh-CN": {
      effect: "预测动效", caption: "等待文案", preview: "预览", placeholder: "输入消息…",
      none: "无", spectrum: "环绕彩光", comet: "单点追光", orbit: "双点环绕",
      pulse: "呼吸光晕", sweep: "环绕扫光", toolbar: "状态指示器",
      hidden: "隐藏", predicting: "预测中", sentence: "正在预测下一句",
      generating: "正在生成输入建议", preparing: "正在准备下一条建议",
      guess: "猜你想问", next: "正在构思下一步", complete: "正在为你补全下一句",
    },
  },
});
