import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" }
];

const nextConfig: NextConfig = {
  // Lets the security test runner build into its own folder without touching the dev server's `.next`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Google Cloud Run (Dockerfile): a self-contained server build. Vercel builds are unchanged.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // GramJS (teachers' own Telegram accounts) runs on the server only, with Node sockets: never bundle it.
  serverExternalPackages: ["telegram"],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com"
      }
    ]
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [
      {
        // Legacy public lesson page. Lessons are only served inside the authorized classroom.
        source: "/courses/:courseSlug/lessons/:lessonSlug",
        destination: "/learn/courses/:courseSlug/lessons/:lessonSlug",
        permanent: false
      },
      {
        // Phase 3: the teacher knowledge base is now the learning materials library.
        source: "/teacher/knowledge",
        destination: "/teacher/materials",
        permanent: false
      }
    ];
  }
};

export default nextConfig;
