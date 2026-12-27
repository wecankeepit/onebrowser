// Card TF1b: whether the process that started a stand-in is gone. The stand-in remembers its parent at its start; when `process.ppid` is anything else it has been adopted
// (macOS: by launchd, pid 1; Linux: by init or by the user's `systemd --user`, which is not 1), so its test's runner is gone. Never "the parent is 1": that missed Linux.
export const parentGone = (first, now) => now !== first;
