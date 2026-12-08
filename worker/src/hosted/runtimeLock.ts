import { createServer, type Server } from "node:net";

// Hosted runtimes run on Linux. An abstract Unix socket is owned by the kernel:
// it has no on-disk file and disappears even after SIGKILL or a sandbox restart.
export function acquireRuntimeLock(name = "softbox-runtime"): Promise<Server> {
  const lock = createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    lock.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error("Another Softbox runtime is already starting or running.")
          : error,
      );
    });
    lock.listen({ path: `\0${name}` }, () => resolve(lock));
  });
}
