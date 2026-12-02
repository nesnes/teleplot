# Storing telemetry on the robot

A robot that nobody watches keeps its telemetry in files: written all the time in segments, with an optional deletion policy, and
written around an event when the program triggers it. This page is the spec of the C++ and Python clients for it (decided with the
user on 2026-12-02; **not built yet**). The files are the binary data files of [`files.md`](files.md): the webapp opens them as they are.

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
- **Bounded memory, never a wait**: each file output has a queue (bounded like `maxQueuedBytes`); when the disk is slower than the
  data, the packets that do not fit are dropped and counted (`teleplot files` stats), the caller never waits for room. The same for
  `maxMemory` of a trigger.
- **`tp.trigger()` costs a flag**: it records the reason and the time, and returns. The file is created by the files thread.
- **Callbacks run where the program chooses**: in `poll()` (or `flush()`), like the handlers of actions, never on the files thread
  (a slow upload there would hold the files back) and never while the lock is held.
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
at that path, forever, with nothing of this page. `File(folder)` is the new one: a folder, files named by Teleplot.

Files are always written in the binary protocol (Python's `protocol=TEXT_PROTOCOL` applies to UDP and functions only): only the
binary format is lossless and can be recognized from its first bytes.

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
2. **what is in force**: the latest sample of each telemetry the output takes, at its own time (written before, a real sample, not a
   new one), so a slow telemetry, a state, a threshold, a structure or a setting is there from the start. Pictures and point clouds
   are not repeated (their size);
3. then the packets as they are sent.

The clients keep the latest sample of each telemetry for this (pictures and clouds excepted).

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
- **On `trigger(reason)`**: the file is created at once and gets what a segment starts with (what is in force before the oldest
  packet kept), the packets in memory, then the packets that follow until `after` has passed; then it is closed. What is written
  is on the disk from the first moment: a crash during `after` loses nothing that came before.
- **The reason** is also a sample: a log of the telemetry `teleplot.trigger`, at the time of the call, so the page shows why the
  file exists (in a log view, or as marks on a chart). It goes to the outputs that take it like any telemetry.
- **Triggered again** while a file is still writing its `after`: the same file goes on and `after` starts again from the new call.
- **Long**: `splitEvery` / `splitAt` apply: a file triggered again and again goes on in a new one, nothing lost between them.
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

With `sendStats()`, per output: bytes written, files written and deleted, bytes left out (disk full, `maxMemory`), callbacks not
called. Label "teleplot files".

## Webapp

The files are the binary files of today. To open many of them:

- the Export and import panel opens several files at once (picked or dropped) and a dropped folder, in the order of their names, as
  one receipt;
- nothing else changes: the `teleplot.trigger` log is a log like any.

## Tests

- C++ (`clients/cpp/tests/`): names, counters, split by time and size, each file readable alone (read back by the library with what
  is in force), quota / age / free disk on a folder that holds other files (never touched), two processes in one folder, triggers
  (before, after, again during after, split, callback, names with several reasons), intervals of `take` (real samples only),
  commands always on UDP.
- Performance (C++ and Python): the time a sample costs the caller, with and without file outputs, `take` / `skip` and triggers;
  with a disk that stalls (a test hook that blocks the files thread) the caller's time does not change, the queue stays within its
  bound and drops are counted; no disk call on the caller's thread (checked by that hook). Run under `-fsanitize=thread`.
- Python: the same files from the same scenario (parity with C++, as `tests/parity.py` does).
- Library: opening several segments gives the same store as one file.

---

[All documentation](README.md) · [Teleplot](../README.md)
