import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  serverExternalPackages: ["@prisma/client", "@prisma/adapter-pg", "pg"],
  allowedDevOrigins: ["192.168.1.200", "192.168.1.229", "192.168.1.190" ,"172.24.112.1","192.168.1.196", "192.168.0.181","192.168.1.240","172.17.240.1:4123","192.168.0.245:4123"],
  output: "standalone",
};

export default nextConfig;
