import type { MetadataRoute } from "next";

/** Cho phép "Thêm vào màn hình chính" trên điện thoại: mở như app riêng, không thanh địa chỉ. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Hoàn Hảo Football CRM",
    short_name: "Hoàn Hảo",
    description: "Quản lý Học viện Bóng đá Hoàn Hảo — Quy Nhơn, Phú Yên, Phù Mỹ",
    lang: "vi",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#102C46",
    theme_color: "#102C46",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
