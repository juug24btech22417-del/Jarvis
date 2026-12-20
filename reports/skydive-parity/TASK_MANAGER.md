# Task Manager · desktop regression

Windows had a System Tools shortcut to System32\Taskmgr.exe. The task was missing from the local application registry and the model fallback could misinterpret an app-only request as a UI control request. The original error also conflated missing, inaccessible and multiple windows.

The app registry now recognizes Task Manager and its executable names. Launch and focus stay on the local app path. Control requests reject an app name reused as the entire target of an open instruction. Missing and ambiguous window errors are distinct.

The first production run (task-manager-raw.json) completed three submissions in 3,044 / 134 / 167 ms with zero model calls. Independent inspection confirmed a single foreground Task Manager window. The first cold HTTP health probe timed out and a subsequent one returned 200 with the expected build ID. The next run (task-reuse-raw.json) failed all three foreground checks despite the same window still existing. Each took over 7.5 seconds. These failures are retained.

The second build asks Windows to reactivate the single instance using its shortcut arguments when foreground focus has not succeeded. The same observed foreground process check is still required. No process termination inside Task Manager or privileged operation was requested or tested.
