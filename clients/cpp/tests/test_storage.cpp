// Storing on the robot (doc/storage.md): files in segments, deletion, triggers, what each output takes, a disk that stalls.
// Usage: test_storage <folder>: writes <folder>/..., which storage.test.js reads back with the library of the page.
#define TELEPLOT_TEST_HOOKS
#define _CRT_SECURE_NO_WARNINGS // (MSVC: fopen)
#include "../Teleplot.h"
#include <atomic>
#include <iostream>
#include <regex>
#include <thread>
#if !defined(_WIN32)
#include <csignal>
#include <sys/resource.h>
#endif

#define CHECK(what, cond) do { if (!(cond)) { std::cerr << "FAIL " << what << " (" #cond ")" << std::endl; std::exit(1); } std::cout << "ok   " << what << std::endl; } while (0)

namespace fs = std::filesystem;
using namespace std::chrono_literals;
static const std::int64_t T0 = 1760000000000000000LL; // ns since 1970
static const std::int64_t MS = 1000000LL;

static std::vector<std::string> names(fs::path const& dir) {
    std::vector<std::string> list;
    std::error_code ec;
    for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) { if (it->is_regular_file()) { list.push_back(it->path().filename().string()); } }
    std::sort(list.begin(), list.end());
    return list;
}
static bool startsAsTeleplot(fs::path const& path) {
    std::FILE* f = std::fopen(path.string().c_str(), "rb");
    if (!f) { return false; }
    unsigned char head[8] = { 0 };
    bool ok = std::fread(head, 1, 8, f) == 8 && std::memcmp(head, "TPLT\n\x01\0\0", 8) == 0;
    std::fclose(f);
    return ok;
}
static void writeFile(fs::path const& path, std::string const& content) { fs::create_directories(path.parent_path()); std::FILE* f = std::fopen(path.string().c_str(), "wb"); if (!f || std::fwrite(content.data(), 1, content.size(), f) != content.size()) { std::exit(2); } std::fclose(f); }
static const std::string MAGIC("TPLT\n\x01\0\0", 8);
static std::uint64_t sizeOf(fs::path const& dir, std::regex const& pattern) {
    std::uint64_t total = 0;
    for (auto const& name : names(dir)) { if (std::regex_match(name, pattern)) { total += fs::file_size(dir / name); } }
    return total;
}
static void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

int main(int argc, char** argv) {
    fs::path root = argc > 1 ? argv[1] : "build/storage";
    fs::remove_all(root);
    fs::create_directories(root);

    // Segments by size: each file can be read alone (what is in force at its start), the names count up
    {
        fs::path dir = root / "segments";
        {
            Teleplot tp(Teleplot::Options().name("robot").flushInterval(0ms).file(Teleplot::File(dir.string()).date(false).splitAt(Teleplot::kB(2))));
            std::int64_t now = T0;
            tp.clock([&] { return Teleplot::ns(now); });
            tp.telemetry("speed").unit("m/s").label("motion");
            tp.telemetry("battery").range(10, 13).update(12.5); // once: in force in every file
            tp.update("state", "docked");
            tp.dashboard("DASH|Robot/Motion:chart:speed");
            for (int i = 0; i < 2000; ++i) { now = T0 + i * MS; tp.update("speed", i); if (i % 50 == 49) { tp.flush(); } }
        }
        auto files = names(dir);
        CHECK("segments: several files", files.size() >= 4);
        bool named = true, magic = true;
        for (std::size_t i = 0; i < files.size(); ++i) {
            char expected[32];
            std::snprintf(expected, sizeof(expected), "robot_%04d.teleplot", static_cast<int>(i + 1));
            named = named && files[i] == expected;
            magic = magic && startsAsTeleplot(dir / files[i]);
        }
        CHECK("segments: named prefix_counter.teleplot, the prefix is the client name", named);
        CHECK("segments: every file starts as a Teleplot file", magic);
        CHECK("segments: about the size asked", fs::file_size(dir / files[1]) < Teleplot::kB(2) * 2);
    }

    // Names with the date; a second run goes on after the highest counter; split by time
    {
        fs::path dir = root / "dated";
        for (int run = 0; run < 2; ++run) {
            Teleplot tp(Teleplot::Options().flushInterval(0ms).file(Teleplot::File(dir.string()).prefix("nav map").splitEvery(60ms)));
            for (int i = 0; i < 20; ++i) { tp.update("x", i); tp.flush(); sleepMs(10); }
        }
        auto files = names(dir);
        std::regex dated(R"(nav-map_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_(\d{4})\.teleplot)");
        bool all = files.size() >= 4;
        std::vector<int> counters;
        for (auto const& name : files) { std::smatch m; all = all && std::regex_match(name, m, dated); if (all) { counters.push_back(std::stoi(m[1])); } }
        CHECK("names: prefix (made safe), UTC date, counter", all);
        std::sort(counters.begin(), counters.end());
        bool distinct = std::adjacent_find(counters.begin(), counters.end()) == counters.end();
        CHECK("split by time; a new run counts on from the highest counter (no name used twice)", distinct && counters.front() == 1 && counters.back() == static_cast<int>(counters.size()));
    }

    // Deletion by quota: the oldest of this output first, nothing else in the folder
    {
        fs::path dir = root / "quota";
        writeFile(dir / "notes.txt", "not ours");
        writeFile(dir / "keep_0001.teleplot", MAGIC + "another prefix");
        writeFile(dir / "log_0000.teleplot", "named like ours, not a Teleplot file");
        writeFile(dir / "log_0002_bumper.teleplot", MAGIC + "names of a trigger: another output");
        writeFile(dir / "log_2026-01-01_00-00-00_0003.teleplot", MAGIC + "names with a date: another output");
        writeFile(dir / "sub" / "log_0001.teleplot", MAGIC + "in a subfolder");
        Teleplot::Stats stats;
        {
            Teleplot tp(Teleplot::Options().flushInterval(0ms).file(Teleplot::File(dir.string()).prefix("log").date(false).splitAt(Teleplot::kB(2)).quota(Teleplot::kB(6))));
            for (int i = 0; i < 5000; ++i) { tp.update("x", i); if (i % 50 == 49) { tp.flush(); sleepMs(1); } }
            sleepMs(100);
            stats = tp.stats();
        }
        std::uint64_t ours = sizeOf(dir, std::regex(R"(log_\d{4}\.teleplot)"));
        CHECK("quota: the files of the output stay within it (and one file)", ours > 0 && ours <= Teleplot::kB(6) + Teleplot::kB(3));
        CHECK("quota: files were deleted, counted", stats.filesDeleted > 0);
        auto files = names(dir);
        auto has = [&](std::string const& n) { return std::find(files.begin(), files.end(), n) != files.end(); };
        CHECK("quota: other files are never touched", has("notes.txt") && has("keep_0001.teleplot") && has("log_0000.teleplot") && has("log_0002_bumper.teleplot") && has("log_2026-01-01_00-00-00_0003.teleplot") && fs::exists(dir / "sub" / "log_0001.teleplot"));
        CHECK("quota: the counter went on after the highest of the prefix", !has("log_0001.teleplot") && !has("log_0003.teleplot"));
    }

    // maxAge, freeDisk
    {
        fs::path dir = root / "age";
        writeFile(dir / "old_0001.teleplot", MAGIC);
        fs::last_write_time(dir / "old_0001.teleplot", fs::file_time_type::clock::now() - 2h);
        {
            Teleplot tp(Teleplot::Options().flushInterval(0ms).file(Teleplot::File(dir.string()).prefix("old").date(false).maxAge(1h)));
            tp.update("x", 1);
            tp.flush();
            sleepMs(150);
        }
        auto files = names(dir);
        CHECK("maxAge: a file older is deleted, the new one is there", files == std::vector<std::string>{ "old_0002.teleplot" });

        fs::path full = root / "full";
        writeFile(full / "full_0001.teleplot", MAGIC);
        writeFile(full / "mine.txt", "x");
        Teleplot::Stats stats;
        {
            Teleplot tp(Teleplot::Options().flushInterval(0ms).file(Teleplot::File(full.string()).prefix("full").date(false).freeDisk(Teleplot::GB(1e9))));
            tp.update("x", 1);
            tp.flush();
            sleepMs(150);
            for (int i = 0; i < 100; ++i) { tp.update("x", i); }
            tp.flush();
            sleepMs(150);
            stats = tp.stats();
        }
        files = names(full);
        CHECK("freeDisk: its own older files go first, never the others", !fs::exists(full / "full_0001.teleplot") && fs::exists(full / "mine.txt"));
        CHECK("freeDisk: no room left: it stops writing, counted", stats.fileDropped > 0);
    }

    // Two writers in one folder with the same prefix: names never shared, the file another one writes is never deleted
    {
        fs::path dir = root / "shared";
        std::atomic<bool> go{true};
        std::thread b([&] {
            Teleplot tp(Teleplot::Options().name("b").flushInterval(0ms).file(Teleplot::File(dir.string()).prefix("dup").date(false)));
            int i = 0;
            while (go) { tp.update("b", i++); tp.flush(); sleepMs(1); }
            tp.update("b.count", i);
        });
        {
            Teleplot tp(Teleplot::Options().name("a").flushInterval(0ms).file(Teleplot::File(dir.string()).prefix("dup").date(false).splitAt(Teleplot::kB(1)).quota(Teleplot::kB(2))));
            for (int i = 0; i < 300; ++i) { tp.update("a", i); tp.flush(); sleepMs(1); }
            sleepMs(100);
        }
        go = false;
        b.join();
        CHECK("two writers: files in place (storage.test.js reads them)", names(dir).size() >= 2);
    }

    // What each output takes
    {
        fs::path dir = root / "routes";
        std::vector<std::byte> live(MAGIC.size());
        std::memcpy(live.data(), MAGIC.data(), MAGIC.size());
        float gain = 1;
        {
            Teleplot tp(Teleplot::Options().name("routes").flushInterval(0ms)
                .output(Teleplot::Output([&](const std::byte* p, std::size_t n) {
                    std::uint32_t size = static_cast<std::uint32_t>(n);
                    for (int i = 0; i < 4; ++i) { live.push_back(static_cast<std::byte>(size >> (8 * i))); }
                    live.insert(live.end(), p, p + n);
                }).take("motors", 100ms).take("*").skip("camera"))
                .file(Teleplot::File(dir.string()).prefix("only").date(false).take("motors"))
                .file(Teleplot::File(dir.string()).prefix("nolabel").date(false).take(Teleplot::NoLabel))
                .file(Teleplot::File(dir.string()).prefix("cam").date(false).take("cam*")));
            std::int64_t now = T0;
            tp.clock([&] { return Teleplot::ns(now); });
            tp.telemetry("motors.left").label("motors");
            tp.telemetry("motors.state").label("motors");
            tp.telemetry("camera.fps").label("camera");
            tp.param("gain", &gain).desc("a setting");
            tp.telemetry("gain").label("camera");
            for (int i = 0; i < 1000; ++i) {
                now = T0 + i * MS;
                tp.update("motors.left", i);
                tp.update("motors.state", "s" + std::to_string(i));
                if (i % 10 == 0) { tp.update("camera.fps", 30); tp.update("free", i); }
                if (i % 100 == 99) { tp.flush(); }
            }
            tp.poll();
        }
        writeFile(dir / "live.teleplot", std::string(reinterpret_cast<const char*>(live.data()), live.size()));
        CHECK("routes: one file per output", names(dir).size() == 4);
    }

    // Triggers: nothing written until trigger(); before, then after; a trigger during after keeps the file going; the callback
    {
        fs::path dir = root / "trigger";
        std::vector<std::string> done;
        std::int64_t start = Teleplot::now().ns, at1 = 0, at2 = 0, at3 = 0;
        bool emptyBefore = false;
        {
            Teleplot tp(Teleplot::Options().name("robot").flushInterval(0ms).file(Teleplot::File(dir.string()).date(false).onTrigger().before(300ms).after(200ms)));
            auto ms = [&] { return (Teleplot::now().ns - start) / MS; };
            int i = 0;
            while (ms() < 1500) {
                tp.update("speed", i++);
                tp.flush();
                if (!at1 && ms() >= 500) { emptyBefore = names(dir).empty(); at1 = Teleplot::now().ns; tp.trigger("bumper", [&](std::string const& path) { done.push_back(path); }); }
                if (!at2 && ms() >= 600) { at2 = Teleplot::now().ns; tp.trigger("arm fault"); }
                if (!at3 && ms() >= 1100) { at3 = Teleplot::now().ns; tp.trigger("bumper"); }
                tp.poll();
                sleepMs(5);
            }
            sleepMs(100);
            tp.poll();
        }
        CHECK("trigger: nothing is written before it", emptyBefore);
        auto files = names(dir);
        CHECK("trigger: one file per recording, named with its reasons (a second during after: the same file)", (files == std::vector<std::string>{ "robot_0001_bumper+arm-fault.teleplot", "robot_0002_bumper.teleplot" }));
        CHECK("trigger: the callback, once, with the path of the complete file", done.size() == 1 && fs::path(done[0]).filename() == "robot_0001_bumper+arm-fault.teleplot");
        writeFile(root / "trigger-times.json", "{\"at1\":" + std::to_string(at1) + ",\"at2\":" + std::to_string(at2) + ",\"at3\":" + std::to_string(at3) + "}");
    }

    // A recording that goes on in new files; many reasons in a name
    {
        fs::path dir = root / "long";
        int calls = 0;
        {
            Teleplot tp(Teleplot::Options().name("robot").flushInterval(0ms).file(Teleplot::File(dir.string()).date(false).onTrigger().before(100ms).after(400ms).splitAt(Teleplot::kB(3))));
            tp.update("x", 0);
            tp.flush();
            tp.trigger("a", [&](std::string const&) { calls++; });
            for (const char* r : { "b", "c", "d", "e" }) { tp.trigger(r); }
            // (for a time, not a count: a sleep of 1 ms is about 15 ms on Windows, and the recording lasts 400 ms)
            std::string note(400, 'n');
            auto start = std::chrono::steady_clock::now();
            for (int i = 0; std::chrono::steady_clock::now() - start < 250ms; ++i) { tp.update("x", i); tp.log("note", note); tp.flush(); sleepMs(1); }
            sleepMs(500);
            tp.poll();
        }
        auto files = names(dir);
        bool full = true; // (every file but the last reached splitAt before the next one started)
        for (std::size_t i = 0; i + 1 < files.size(); ++i) { full = full && fs::file_size(dir / files[i]) >= 3000; }
        CHECK("trigger: long, it goes on in several files (each about splitAt, not one per packet)", files.size() >= 2 && full);
        CHECK("trigger: 3 reasons at most in a name, then how many more", files[0] == "robot_0001_a+b+c+2more.teleplot");
        CHECK("trigger: the callback once per file that holds its trigger", calls == static_cast<int>(files.size()));
    }

    // What a sample costs the caller (flushes included): files and choices must cost little more than a function output alone
    {
        fs::path dir = root / "cost";
        auto cost = [&](Teleplot::Options options) {
            Teleplot tp(options.name("cost").flushInterval(0ms).maxQueuedBytes(Teleplot::MB(64)));
            tp.telemetry("a").label("motors");
            tp.telemetry("b").label("camera");
            const int N = 200000;
            auto t0 = std::chrono::steady_clock::now();
            for (int i = 0; i < N; ++i) { tp.update(i % 2 ? "a" : "b", i); if (i % 100 == 99) { tp.flush(); } }
            return std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - t0).count() / N;
        };
        auto none = [](const std::byte*, std::size_t) {};
        double base = cost(Teleplot::Options().output(none));
        double files = cost(Teleplot::Options().output(none).file(Teleplot::File((dir / "a").string()).splitAt(Teleplot::MB(1))));
        double routes = cost(Teleplot::Options().output(Teleplot::Output(none).take("motors", 1ms).take("*")).file(Teleplot::File((dir / "b").string()).skip("camera")));
        double trigger = cost(Teleplot::Options().output(none).file(Teleplot::File((dir / "c").string()).onTrigger()));
        std::printf("     ns per sample for the caller: function output %.0f, + files %.0f, + choices %.0f, + trigger %.0f\n", base, files, routes, trigger);
        CHECK("cost: files, choices and a trigger stay within a few times a plain output", files < base * 4 + 200 && routes < base * 4 + 200 && trigger < base * 4 + 200);
    }

#if !defined(TELEPLOT_SINGLE_THREAD)
    // A disk that stalls: the caller never waits, the queue stays within its bound, nothing is written by the caller
    {
        fs::path dir = root / "stall";
        std::atomic<bool> blocked{true};
        Teleplot::Stats stats;
        double seconds;
        bool nothingYet;
        {
            Teleplot tp(Teleplot::Options().flushInterval(0ms).maxQueuedBytes(Teleplot::kB(64)).file(Teleplot::File(dir.string()).date(false).onTrigger()).file(Teleplot::File(dir.string()).prefix("all").date(false)));
            tp.filesHook = [&] { while (blocked) { sleepMs(1); } };
            auto t0 = std::chrono::steady_clock::now();
            for (int i = 0; i < 20000; ++i) { tp.update("x", i); if (i % 100 == 99) { tp.flush(); } }
            tp.trigger("stalled");
            tp.flush();
            seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            nothingYet = !fs::exists(dir) || names(dir).empty();
            stats = tp.stats();
            blocked = false;
        }
        std::cout << "     20 000 samples with a stalled disk: " << seconds * 1000 << " ms for the caller" << std::endl;
        CHECK("stalled disk: the caller does not wait for it", seconds < 1.0);
        CHECK("stalled disk: nothing written by the caller's thread", nothingYet);
        CHECK("stalled disk: the queue stays within its bound, what is left out is counted", stats.fileDropped > 0);
        CHECK("stalled disk: written once it comes back", names(dir).size() == 2);
    }
#endif
#if !defined(_WIN32)
    // A write the system refuses (a limit on the size of files stands for a full disk): the file is cut back to whole packets (read
    // without problems), counted, tried again 10 s later
    {
        fs::path dir = root / "failed";
        std::signal(SIGXFSZ, SIG_IGN);
        rlimit before{}, limit{};
        getrlimit(RLIMIT_FSIZE, &before);
        limit = before;
        limit.rlim_cur = 20000;
        Teleplot::Stats stats;
        {
            Teleplot tp(Teleplot::Options().name("robot").flushInterval(0ms).file(Teleplot::File(dir.string()).date(false)).file((dir / "plain.teleplot").string()));
            setrlimit(RLIMIT_FSIZE, &limit);
            for (int i = 0; i < 5000; ++i) { tp.update("x", i); if (i % 50 == 49) { tp.flush(); sleepMs(1); } }
            sleepMs(100);
            stats = tp.stats();
        }
        setrlimit(RLIMIT_FSIZE, &before);
        CHECK("a write refused: counted, what is left out too", stats.sendErrors > 0 && stats.fileDropped > 0);
        CHECK("a write refused: one file (the next one in 10 s), cut back within the limit", names(dir) == (std::vector<std::string>{ "plain.teleplot", "robot_0001.teleplot" }) && fs::file_size(dir / "robot_0001.teleplot") <= 20000 && fs::file_size(dir / "plain.teleplot") <= 20000);
    }
#endif
    std::cout << "storage ok" << std::endl;
}
