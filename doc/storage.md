# Storing telemetry on the robot

A robot that nobody watches keeps its telemetry in files: written all the time in segments, with an optional deletion policy, and
written around an event when the program triggers it. The C++ and Python clients do it (decided with the user and built on
2026-12-02; example 27 of every client that has it). The files are the binary data files of [`files.md`](files.md): the webapp opens
them as they are.

What it is not: a database, nor a summary of old data. Teleplot never invents telemetry: files are cut, deleted or thinned (fewer real
samples), never averaged.

## In short

```cpp
using namespace std::chrono_literals;

Teleplot tp(Teleplot::Options()
    .udp(Teleplot::Udp("127.0.0.1")
        .take("camera", 500ms).take("*"))                     // live, over Wi-Fi: pictures twice per second
    .file(Teleplot::File("logs").prefix("robot")              // everything but the camera, all the time
        .splitEvery(10min).splitAt(Teleplot::MB(64))
        .quota(Teleplot::GB(2)).maxAge(24h * 7).freeDisk(Teleplot::GB(1))
        .skip("camera"))
    .file(Teleplot::File("logs").prefix("history")            // months of a few things, at a low rate
        .take("motors", 1s).take("battery", 10s)
        .splitEvery(24h).maxAge(24h * 90))
    .file(Teleplot::File("logs/triggers").prefix("robot")     // written only when triggered
        .onTrigger().before(1min).after(30s).maxMemory(Teleplot::MB(128))
        .splitEvery(10min).quota(Teleplot::GB(5))
        .take("camera", 200ms).take("*")));

tp.trigger("bumper");
tp.trigger("arm_fault", [](const std::string& path) { upload(path); });
```

Four features, each usable alone:

| Feature | Options | Applies to |
|---|---|---|
| Choosing telemetries | `take`, `skip` | every output: `Udp`, `File`, `Output` |
| Segments | `prefix`, `date`, `splitEvery`, `splitAt` | `File` |
| Deletion (off by default) | `quota`, `maxAge`, `freeDisk` | `File` |
| Trigger | `onTrigger`, `before`, `after`, `maxMemory`, and `tp.trigger()` | `File` |

## Performance first

Storing must never slow down the program that sends: a robot's control loop calls Teleplot, and a slow SD card, a full disk, a
network that stalls or a folder of thousands of files must not reach it. Every choice below follows from that; an implementation that
breaks one of these rules is wrong even if its files are right.

- **No disk operation on the caller's thread**, whatever `sendFrom` says: writing, creating, renaming, deleting, listing a folder,
  asking for the free space. Files have a thread of their own (one per `Teleplot`, started only when there is a `File(folder)`
  output; priority and affinity of the `threadPriority` / `threadAffinity` options, like the sending thread).
- **No waiting on the network**: UDP sockets stay non-blocking (as today); a packet the system does not take is dropped and counted.
- **Bounded memory, never a wait**: each file output has a queue (bounded by `maxQueuedBytes`, each); when the disk is slower than the
  data, the packets that do not fit are dropped and counted (`teleplot files` stats), the caller never waits for room. The same for
  `maxMemory` of a trigger.
- **`tp.trigger()` costs a flag**: it records the reason and the time, and returns. The file is created by the files thread.
- **Callbacks run where the program chooses**: in `poll()` (or `flush()`), like the handlers of actions, never on the files thread
  (a slow upload there would hold the files back), never on the sending thread of `sendFrom(Thread)`, and never while the lock is
  held.
- **The start of a file waits too**: when the files thread is behind (its queue more than half full), a new file or a checkpoint is
  asked again at the next send instead of growing the queue.
- **Encoded once, shared**: samples are encoded when given, as today. Packets are built once per set of outputs that take the same
  thing (outputs without `take` / `skip` share one packet, as today); the files thread and the trigger buffers hold those bytes
  without copying them again.
- **Choosing is not per sample**: what an output takes is decided once per telemetry (its label is known) and cached; a new label
  decides again. An interval is one comparison per sample and output. Outputs without `take` / `skip` cost what they cost today.
- **Few system calls**: files are written in large blocks (every `flushInterval` at most, or 64 kB), never one write per sample; no
  `fsync` per write (data is given to the system at each write and synced when a file closes: a power cut loses at most the last
  moments of the file being written); the files of an output are listed when it starts, then followed in memory (sizes, times),
  with a new listing once per minute for what other processes do; the free space is asked for at most every 10 s.
- **`TELEPLOT_SINGLE_THREAD`** (C++, a program that uses its Teleplot from one thread and wants no thread started): there is no
  files thread, so the files are written in `flush()` / `poll()`, on the caller's thread, as `TeleplotImage.h` then encodes in
  `send()`. The program chose it; everything else holds (blocks, no `fsync` per write, bounded memory, the folder followed in
  memory).
- **Python**: the same threads; file writes release the GIL.

## Outputs

Outputs are named by their destination: `Teleplot::Udp(host, port = 47269)`, `Teleplot::File(folder)`, `Teleplot::Output(fn)`. They
are given to `Options().udp(...)`, `.file(...)`, `.output(...)`, as many as wanted.

The calls of today stay and mean what they meant: `.udp(host, port)` and `.output(fn)` take everything, `.file(path)` writes one file
at that path, forever (by the files thread too, nothing else of this page). `File(folder)` is the new one: a folder, files named by
Teleplot.

Files are written in the binary protocol: only the binary format is lossless and can be recognized from its first bytes. Python's
`protocol=TEXT_PROTOCOL` therefore refuses `File(folder)`, `take` and `skip` (its `file=path` gets the text lines, as before).

## Choosing telemetries

- `take(pattern[, interval])`: the telemetries whose **label** matches the pattern. `*` stands for any characters (`motor*`, `*`); no
  other wildcard. Labels are groups, a `/` in them means nothing ([`dashboard-text.md`](dashboard-text.md)).
- `skip(pattern)`: leaves out the telemetries whose label matches; wins over `take`.
- The **first** `take` that matches gives the interval: `.take("camera", 1s).take("*")` = the camera once per second, everything
  else in full.
- No `take`: everything (as outputs do today). A `skip` alone: everything but that.
- A telemetry without a label has the label `""`: `*` takes it, `Teleplot::NoLabel` (`""`) names only those.
- Each output reads on its own: nothing depends on what the other outputs take. A telemetry can go to several outputs.
- Settings and actions ([`telecmd.md`](telecmd.md)), and the answers to calls, always go to the outputs that are not files (`Udp`,
  `Output`), whatever `take` and `skip` say: the page cannot command what it does not see.

**Interval**: a sample is written when its time is at least `interval` after the last sample of that telemetry the output wrote. It
is written as it was given: no average, no interpolation. It applies to numbers (1D, 2D, 3D, poses of shapes), pictures and point
clouds. Texts, logs, states, stacks and moments, structures (`enum`, `edges`), thresholds, descriptions and dashboards are always
written: a state change left out would say it changed later than it did. (`maxRate()` of a telemetry still applies before, to every
output.)

## Segments

```cpp
Teleplot::File("logs")              // the folder, created if missing
    .prefix("robot")                // default: the client name (the name of the program)
    .date(true)                     // default: true
    .splitEvery(10min)              // a new file after this long (default: never)
    .splitAt(Teleplot::MB(64))      // or at this size, whichever first (default: never)
```

**Names**: `<prefix>_<date>_<counter>.teleplot`, or `<prefix>_<counter>.teleplot` without a date.

- **date**: when the file starts, UTC, `2026-12-02_14-05-00` (sorts by time, no daylight saving jump).
- **counter**: 4 digits or more (`0001`), one more than the highest of that prefix in the folder, in the files written or kept by
  any run. Names sort by counter even if the clock of the robot jumps.
- Characters of the prefix outside `A-Z a-z 0-9 . -` become `-` (the `_` separates the parts).

Every run starts a new file. Each file can be read alone; it starts with:

1. the magic, the client name, the dashboard lines kept by the client, the descriptions (attributes, shapes, cameras: what is sent
   again every `describeInterval`);
2. **what is in force**: the samples sent once (shapes, cameras, thresholds, structures) and the latest sample sent of each stream
   (numbers and texts) of the telemetries the output takes, each at its own time and with the time reference it was sent with, so the
   page reads the very same time and keeps the repeat once (a real sample, not a new one). A slow telemetry, a state or a setting is
   there from the start; a latest sample not sent yet is not repeated: it comes in the file anyway. Pictures and point clouds are
   not repeated (their size);
3. then the packets as they are sent.

The clients keep the latest sample of each stream for this (only when there is a `File(folder)` output). A size or time split waits
for something to write: no file holds only what was in force.

**A write the system refuses** (disk full, a limit on the size of files, a removed card): the file is closed and cut back to the
packets that reached the system whole, so it is still read without problems (a file that holds not even its magic is deleted), the
error is counted, what comes is left out (counted). A new file, that starts with what is in force, is tried 10 s later. A plain
`file(path)` is opened again then and goes on at its end.

## Deletion

Off by default: without these options, files pile up and nothing is ever deleted.

```cpp
    .quota(Teleplot::GB(2))         // the files of this output never take more than this
    .maxAge(24h * 7)                // files last written longer ago than this are deleted
    .freeDisk(Teleplot::GB(1))      // and this much is left on the disk
```

- The oldest files (by counter) go first.
- **Only Teleplot files of this output**: a file is considered only when its name has the shape of this output's names (its prefix,
  its folder, directly in it, never a subfolder) **and** it starts with the magic of a Teleplot file. Anything else is never deleted,
  moved, nor counted in the quota.
- The file being written counts in the quota and is never deleted; when it alone would pass the quota, it is closed (a split).
- `maxAge` reads the time the file was last written (so files without a date in their name too).
- Checked when the output starts, when a file closes, and every 10 s, by the files thread (see "Performance first").
- When the disk has less than `freeDisk` and this output has nothing left to delete, it **stops writing** until there is room (the
  bytes left out are counted in the stats): the disk of the robot is never filled by Teleplot.
- Sizes: `Teleplot::kB()`, `MB()`, `GB()` are powers of 1000 (as disks are sold).

## Trigger

A file with `onTrigger()` writes nothing until the program calls `tp.trigger()`. It keeps what it would write in memory, for
`before`, then writes that and goes on for `after`.

```cpp
    .onTrigger()                    // written only when triggered
    .before(1min)                   // kept in memory, written when triggered (default: 1 min)
    .after(30s)                     // written after the trigger (default: 30 s)
    .maxMemory(Teleplot::MB(128))   // the memory it may use (default: 64 MB)

tp.trigger("bumper");                                         // every file with onTrigger()
tp.trigger("arm_fault", [](const std::string& path) { ... }); // called once that file is complete
```

- **In memory**: the packets for that file (after `take`, `skip` and intervals), for `before`, measured on the steady clock of the
  client when they were queued. Older ones are dropped, and so is the oldest part when `maxMemory` is reached (`before` is then
  shorter, counted in the stats). Pictures fill it: an interval on them is the main lever. Why not the times of the samples: they
  can be on any clock (`at(t)`: a sensor's time, a time since boot, a batch sent late), the wall clock jumps (NTP, an RTC set at
  boot), a packet mixes samples of several times, and `after` would wait on clocks the client does not control. Every sample is
  still written with its own time.
- **Checkpoints**: what a segment starts with (what is in force) is put in the memory every quarter of `before`, at least every
  second; the memory starts at the latest checkpoint at or before `now - before`, so a file may start up to that much earlier than
  `before` (never later).
- **On `trigger(reason)`**: the file is created at once and gets the memory (its checkpoint first), then the packets that follow
  until `after` has passed; then it is closed. What is written is on the disk from the first moment: a crash during `after` loses
  nothing that came before.
- **The reason** is also a sample: a log of the telemetry `teleplot.trigger`, at the time of the call, so the page shows why the
  file exists (in a log view, or as marks on a chart). It goes to the outputs that take it like any telemetry.
- **Triggered again** while a file is still writing its `after`: the same file goes on and `after` starts again from the new call.
- **Long**: `splitEvery` / `splitAt` apply: a file triggered again and again goes on in a new one that starts with what is in force
  (a checkpoint asked of the sending side, within a send), so it can be read alone, nothing is lost between them and the files read
  together hold every sample once. (A replay of the memory from the latest checkpoint was tried first: it held samples twice, and
  when it was larger than `splitAt` it made a file per packet.)
- **Callback**: called when the file that holds the trigger is complete (closed), with its path, once per file (a trigger whose
  `after` goes on into a second file is called for both). Called in `poll()` (or `flush()`), like the handlers of actions, never
  while the lock of the client is held: it may call Teleplot; whatever it does takes the time of the thread that polls, so a long
  upload belongs on a thread of the program. Not called when the file could not be written (counted in the stats).
- **Names**: `<prefix>_<date>_<counter>_<reasons>.teleplot` (the date of the first trigger). Reasons: the distinct reasons of the
  triggers that file holds, in the order of their first call, joined by `+`: `robot_2026-12-02_14-05-00_0004_bumper+arm_fault`.
  At most 3 reasons and 64 characters, then the count of the others: `_bumper+arm_fault+lidar+2more`. Characters outside
  `A-Z a-z 0-9 . -` become `-`; no reason gives `trigger`. While it is written the file has the name of its first reason; it is
  renamed when it closes if more came (after a crash it keeps the first one). All the reasons, with their times, are in the file.
- Deletion and its options work as for other files, on the files of this output: kept files have their own quota.

## Several processes

Several programs (or several copies of one) may write in the same folder at the same time:

- The default prefix is the program's name: two programs never share names. Two copies of one program should get a prefix each;
  if they do not, they still do not collide:
- files are created exclusively (`O_EXCL`, `CREATE_NEW`): a name already taken moves the counter on and tries again;
- a process holds a lock on the file it writes (`flock`, the share mode on Windows): deletion skips a file another process locks;
- `quota` and `maxAge` cover the files of that prefix, whoever wrote them; `freeDisk` deletes only the files of that prefix.

## Python

The same names, outputs as keyword arguments (one or a list):

```python
tp = Teleplot(udp=Teleplot.Udp("127.0.0.1").take("camera", Teleplot.ms(500)).take("*"),
              file=[Teleplot.File("logs").prefix("robot").splitEvery(Teleplot.minutes(10)).splitAt(Teleplot.MB(64))
                        .quota(Teleplot.GB(2)).maxAge(Teleplot.days(7)).skip("camera"),
                    Teleplot.File("logs/triggers").prefix("robot").onTrigger().before(Teleplot.minutes(1)).after(30)
                        .take("camera", Teleplot.ms(200)).take("*")])
tp.trigger("bumper", lambda path: upload(path))
```

Durations are seconds, as for the other options; `Teleplot.ms()`, `minutes()`, `hours()`, `days()` write them readably.

## Not in this spec

- The Arduino library: its outputs are `Print`s and it has no files to name, nor the memory for a trigger. Later, through a callback
  that opens the next file.
- Reaching the files written before a restart with a trigger (`before` covers this run only).

## Stats

For all the file outputs of a client: `stats()` has `fileBytes`, `filesWritten`, `filesDeleted`, `fileDropped` (bytes left out:
queue full, disk full, `maxMemory`); file errors (a file that cannot be created, a write that fails) count in `sendErrors`. With
`sendStats()`: `teleplot.fileBytes` (per second), `teleplot.filesWritten`, `.filesDeleted`, `.fileDropped`, label "teleplot files".

## Webapp

The files are the binary files of today. To open many of them:

- the library reads binary files one after the other as one ([`files.md`](files.md) "Binary file");
- the Export and import panel takes the binary files chosen or dropped together, and the files of a dropped folder (`filesOfDrop` in
  `main.js`), in the order of their names, as one file: one receipt, one entry of the session to take back;
- nothing else changes: the `teleplot.trigger` log is a log like any.

Checked in a browser with the segments of the C++ test dropped out of order (one receipt, every sample once); a folder dropped by
hand is not checked yet (a script cannot drop one).

## Tests

- C++: [`clients/cpp/tests/test_storage.cpp`](../clients/cpp/tests/test_storage.cpp) (also built with `TELEPLOT_SINGLE_THREAD`):
  names, counters, split by time and size, quota / age / free disk on a folder that holds other files (never touched), two writers in
  one folder, what each output takes, triggers (before, after, again during after, split, callback, names with several reasons), the
  cost of a sample for the caller, a stalled disk (`TELEPLOT_TEST_HOOKS`: `filesHook` blocks the files thread; the caller does not
  wait, nothing is written by it, the queue stays within its bound). Clean under `-fsanitize=thread` and `address,undefined`.
- Python: [`clients/python/tests/test_storage.py`](../clients/python/tests/test_storage.py), the same scenarios.
- The page reads the files of both with the same checks,
  [`clients/cpp/tests/storage.test.js`](../clients/cpp/tests/storage.test.js): each segment alone has what is in force, the
  segments together give every sample once, the file another writer writes is never deleted, intervals keep real samples and
  never thin texts, skip wins, settings reach the live outputs, a trigger holds before and after and its reasons.

---

[All documentation](README.md) · [Teleplot](../README.md)
