# Storing on the robot (doc/storage.md), the scenarios of clients/cpp/tests/test_storage.cpp written with the Python client: files in
# segments, deletion, triggers, what each output takes, a disk that stalls. Usage: python3 tests/test_storage.py <folder>; the files are
# read back by the library of the page with the same checks as the C++ ones (tests/storage.test.js).
import json
import os
import re
import shutil
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from teleplot import Teleplot  # noqa: E402

failures = 0
T0 = 1760000000000000000  # ns since 1970
MS = 1000000
MAGIC = b"TPLT\n\x01\x00\x00"


def check(what, condition):
    global failures
    print(("ok   " if condition else "FAIL ") + what)
    if not condition:
        failures += 1


def names(folder):
    return sorted(n for n in os.listdir(folder) if os.path.isfile(os.path.join(folder, n))) if os.path.isdir(folder) else []


def write_file(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(content)


root = sys.argv[1] if len(sys.argv) > 1 else "build/storage"
shutil.rmtree(root, ignore_errors=True)
os.makedirs(root)
ms = Teleplot.ms

# Segments by size: each file can be read alone (what is in force at its start), the names count up
folder = os.path.join(root, "segments")
now = [T0]
with Teleplot(name="robot", flushInterval=0, file=Teleplot.File(folder).date(False).splitAt(Teleplot.kB(2))) as tp:
    tp.clock(lambda: Teleplot.ns(now[0]))
    tp.telemetry("speed").unit("m/s").label("motion")
    tp.telemetry("battery").range(10, 13).update(12.5)
    tp.update("state", "docked")
    tp.dashboard("DASH|Robot/Motion:chart:speed")
    for i in range(2000):
        now[0] = T0 + i * MS
        tp.update("speed", i)
        if i % 50 == 49:
            tp.flush()
files = names(folder)
check("segments: several files", len(files) >= 4)
check("segments: named prefix_counter.teleplot, the prefix is the client name", files == ["robot_%04d.teleplot" % (i + 1) for i in range(len(files))])
check("segments: every file starts as a Teleplot file", all(open(os.path.join(folder, f), "rb").read(8) == MAGIC for f in files))

# Names with the date; a second run goes on after the highest counter; split by time
folder = os.path.join(root, "dated")
for run in range(2):
    with Teleplot(flushInterval=0, file=Teleplot.File(folder).prefix("nav map").splitEvery(ms(60))) as tp:
        for i in range(20):
            tp.update("x", i)
            tp.flush()
            time.sleep(0.01)
files = names(folder)
matches = [re.fullmatch(r"nav-map_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_(\d{4})\.teleplot", n) for n in files]
check("names: prefix (made safe), UTC date, counter", len(files) >= 4 and all(matches))
counters = sorted(int(m.group(1)) for m in matches if m)
check("split by time; a new run counts on from the highest counter", counters == list(range(1, len(counters) + 1)))

# Deletion by quota: the oldest of this output first, nothing else in the folder
folder = os.path.join(root, "quota")
write_file(os.path.join(folder, "notes.txt"), b"not ours")
write_file(os.path.join(folder, "keep_0001.teleplot"), MAGIC + b"another prefix")
write_file(os.path.join(folder, "log_0000.teleplot"), b"named like ours, not a Teleplot file")
write_file(os.path.join(folder, "log_0002_bumper.teleplot"), MAGIC + b"names of a trigger: another output")
write_file(os.path.join(folder, "log_2026-01-01_00-00-00_0003.teleplot"), MAGIC + b"names with a date: another output")
write_file(os.path.join(folder, "sub", "log_0001.teleplot"), MAGIC + b"in a subfolder")
with Teleplot(flushInterval=0, file=Teleplot.File(folder).prefix("log").date(False).splitAt(Teleplot.kB(2)).quota(Teleplot.kB(6))) as tp:
    for i in range(5000):
        tp.update("x", i)
        if i % 50 == 49:
            tp.flush()
            time.sleep(0.001)
    time.sleep(0.1)
    stats = tp.stats()
ours = sum(os.path.getsize(os.path.join(folder, n)) for n in names(folder) if re.fullmatch(r"log_\d{4}\.teleplot", n))
check("quota: the files of the output stay within it (and one file)", 0 < ours <= Teleplot.kB(9))
check("quota: files were deleted, counted", stats.filesDeleted > 0)
files = names(folder)
check("quota: other files are never touched", all(n in files for n in ("notes.txt", "keep_0001.teleplot", "log_0000.teleplot", "log_0002_bumper.teleplot",
                                                                       "log_2026-01-01_00-00-00_0003.teleplot")) and os.path.exists(os.path.join(folder, "sub", "log_0001.teleplot")))
check("quota: the counter went on after the highest of the prefix", "log_0001.teleplot" not in files and "log_0003.teleplot" not in files)

# maxAge, freeDisk
folder = os.path.join(root, "age")
write_file(os.path.join(folder, "old_0001.teleplot"), MAGIC)
os.utime(os.path.join(folder, "old_0001.teleplot"), (time.time() - 7200, time.time() - 7200))
with Teleplot(flushInterval=0, file=Teleplot.File(folder).prefix("old").date(False).maxAge(Teleplot.hours(1))) as tp:
    tp.update("x", 1)
    tp.flush()
    time.sleep(0.15)
check("maxAge: a file older is deleted, the new one is there", names(folder) == ["old_0002.teleplot"])
folder = os.path.join(root, "full")
write_file(os.path.join(folder, "full_0001.teleplot"), MAGIC)
write_file(os.path.join(folder, "mine.txt"), b"x")
with Teleplot(flushInterval=0, file=Teleplot.File(folder).prefix("full").date(False).freeDisk(Teleplot.GB(1e9))) as tp:
    tp.update("x", 1)
    tp.flush()
    time.sleep(0.15)
    for i in range(100):
        tp.update("x", i)
    tp.flush()
    time.sleep(0.15)
    stats = tp.stats()
check("freeDisk: its own older files go first, never the others", not os.path.exists(os.path.join(folder, "full_0001.teleplot")) and os.path.exists(os.path.join(folder, "mine.txt")))
check("freeDisk: no room left: it stops writing, counted", stats.fileDropped > 0)

# Two writers in one folder with the same prefix: names never shared, the file another one writes is never deleted
folder = os.path.join(root, "shared")
go = [True]


def writer_b():
    with Teleplot(name="b", flushInterval=0, file=Teleplot.File(folder).prefix("dup").date(False)) as tp:
        i = 0
        while go[0]:
            tp.update("b", i)
            tp.flush()
            i += 1
            time.sleep(0.001)
        tp.update("b.count", i)


b = threading.Thread(target=writer_b)
b.start()
with Teleplot(name="a", flushInterval=0, file=Teleplot.File(folder).prefix("dup").date(False).splitAt(Teleplot.kB(1)).quota(Teleplot.kB(2))) as tp:
    for i in range(300):
        tp.update("a", i)
        tp.flush()
        time.sleep(0.001)
    time.sleep(0.1)
go[0] = False
b.join()
check("two writers: files in place (storage.test.js reads them)", len(names(folder)) >= 2)

# What each output takes
folder = os.path.join(root, "routes")
live = bytearray(MAGIC)
now = [T0]


def collect(packet):
    live.extend(len(packet).to_bytes(4, "little") + packet)


with Teleplot(name="routes", flushInterval=0,
              output=Teleplot.Output(collect).take("motors", ms(100)).take("*").skip("camera"),
              file=[Teleplot.File(folder).prefix("only").date(False).take("motors"),
                    Teleplot.File(folder).prefix("nolabel").date(False).take(Teleplot.NoLabel),
                    Teleplot.File(folder).prefix("cam").date(False).take("cam*")]) as tp:
    tp.clock(lambda: Teleplot.ns(now[0]))
    tp.telemetry("motors.left").label("motors")
    tp.telemetry("motors.state").label("motors")
    tp.telemetry("camera.fps").label("camera")
    tp.param("gain", 1.0).desc("a setting")
    tp.telemetry("gain").label("camera")
    for i in range(1000):
        now[0] = T0 + i * MS
        tp.update("motors.left", i)
        tp.update("motors.state", "s%d" % i)
        if i % 10 == 0:
            tp.update("camera.fps", 30)
            tp.update("free", i)
        if i % 100 == 99:
            tp.flush()
    tp.poll()
write_file(os.path.join(folder, "live.teleplot"), bytes(live))
check("routes: one file per output", len(names(folder)) == 4)

# Triggers: nothing written until trigger(); before, then after; a trigger during after keeps the file going; the callback
folder = os.path.join(root, "trigger")
done = []
start = time.time_ns()
at = [0, 0, 0]
empty_before = False
with Teleplot(name="robot", flushInterval=0, file=Teleplot.File(folder).date(False).onTrigger().before(ms(300)).after(ms(200))) as tp:
    i = 0
    while (time.time_ns() - start) / MS < 1500:
        tp.update("speed", i)
        i += 1
        tp.flush()
        elapsed = (time.time_ns() - start) / MS
        if not at[0] and elapsed >= 500:
            empty_before = not names(folder)
            at[0] = time.time_ns()
            tp.trigger("bumper", done.append)
        if not at[1] and elapsed >= 600:
            at[1] = time.time_ns()
            tp.trigger("arm fault")
        if not at[2] and elapsed >= 1100:
            at[2] = time.time_ns()
            tp.trigger("bumper")
        tp.poll()
        time.sleep(0.005)
    time.sleep(0.1)
    tp.poll()
check("trigger: nothing is written before it", empty_before)
check("trigger: one file per recording, named with its reasons", names(folder) == ["robot_0001_bumper+arm-fault.teleplot", "robot_0002_bumper.teleplot"])
check("trigger: the callback, once, with the path of the complete file", len(done) == 1 and os.path.basename(done[0]) == "robot_0001_bumper+arm-fault.teleplot")
write_file(os.path.join(root, "trigger-times.json"), json.dumps({"at1": at[0], "at2": at[1], "at3": at[2]}).encode())

# A recording that goes on in new files; many reasons in a name
folder = os.path.join(root, "long")
calls = []
with Teleplot(name="robot", flushInterval=0, file=Teleplot.File(folder).date(False).onTrigger().before(ms(100)).after(ms(400)).splitAt(Teleplot.kB(3))) as tp:
    tp.update("x", 0)
    tp.flush()
    tp.trigger("a", calls.append)
    for r in "bcde":
        tp.trigger(r)
    note = "n" * 400
    start, i = time.monotonic(), 0
    while time.monotonic() - start < 0.25:  # (for a time, not a count: the recording lasts 400 ms)
        tp.update("x", i)
        tp.log("note", note)
        tp.flush()
        time.sleep(0.001)
        i += 1
    time.sleep(0.5)
    tp.poll()
files = names(folder)
check("trigger: long, it goes on in several files (each about splitAt, not one per packet)", len(files) >= 2 and all(os.path.getsize(os.path.join(folder, f)) >= 3000 for f in files[:-1]))
check("trigger: 3 reasons at most in a name, then how many more", files[:1] == ["robot_0001_a+b+c+2more.teleplot"])
check("trigger: the callback once per file that holds its trigger", len(calls) == len(files))

# A disk that stalls: the caller never waits, the queue stays within its bound, nothing is written by the caller
folder = os.path.join(root, "stall")
blocked = [True]
with Teleplot(flushInterval=0, maxQueuedBytes=Teleplot.kB(64), file=[Teleplot.File(folder).date(False).onTrigger(), Teleplot.File(folder).prefix("all").date(False)]) as tp:
    tp.filesHook = lambda: [time.sleep(0.001) for _ in iter(lambda: blocked[0], False)]
    t0 = time.monotonic()
    for i in range(20000):
        tp.update("x", i)
        if i % 100 == 99:
            tp.flush()
    tp.trigger("stalled")
    tp.flush()
    seconds = time.monotonic() - t0
    nothing_yet = not names(folder)
    stats = tp.stats()
    blocked[0] = False
print("     20 000 samples with a stalled disk: %.0f ms for the caller" % (seconds * 1000))
check("stalled disk: nothing written by the caller's thread", nothing_yet)
check("stalled disk: the queue stays within its bound, what is left out is counted", stats.fileDropped > 0)
check("stalled disk: written once it comes back", len(names(folder)) == 2)

# A write the system refuses (a limit on the size of files stands for a full disk): the file is cut back to whole packets (read without
# problems), counted, tried again 10 s later
if os.name == "posix":
    import resource
    import signal
    folder = os.path.join(root, "failed")
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
    before = resource.getrlimit(resource.RLIMIT_FSIZE)
    with Teleplot(name="robot", flushInterval=0, file=[Teleplot.File(folder).date(False), os.path.join(folder, "plain.teleplot")]) as tp:
        resource.setrlimit(resource.RLIMIT_FSIZE, (20000, before[1]))
        try:
            for i in range(5000):
                tp.update("x", i)
                if i % 50 == 49:
                    tp.flush()
                    time.sleep(0.001)
            time.sleep(0.1)
            stats = tp.stats()
        finally:
            resource.setrlimit(resource.RLIMIT_FSIZE, before)
    check("a write refused: counted, what is left out too", stats.sendErrors > 0 and stats.fileDropped > 0)
    check("a write refused: one file (the next one in 10 s), cut back within the limit",
          names(folder) == ["plain.teleplot", "robot_0001.teleplot"] and all(os.path.getsize(os.path.join(folder, n)) <= 20000 for n in names(folder)))

if failures:
    print("%d failure(s)" % failures)
    sys.exit(1)
print("storage ok")
