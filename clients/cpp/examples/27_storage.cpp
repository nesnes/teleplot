// 27. Storing on the robot (doc/storage.md): files in segments that make room for new ones, a slower history of one label, and files
// written only when something happens (what came just before, then just after).
#include "../Teleplot.h"
#include <cmath>
#include <cstdio>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    Teleplot& tp = Teleplot::instance();
    tp.setOptions(Teleplot::Options()
        .udp("127.0.0.1", 47269)
        .file(Teleplot::File("logs").prefix("robot").splitEvery(10min).splitAt(Teleplot::MB(64)).quota(Teleplot::GB(2)).maxAge(24h * 7))
        .file(Teleplot::File("logs").prefix("history").take("heat", 1min).maxAge(24h * 90))
        .file(Teleplot::File("logs/triggers").prefix("robot").onTrigger().before(1min).after(30s).quota(Teleplot::GB(1))));
    tp.telemetry("temperature").unit("°C").label("heat");
    bool hot = false;
    for (double t = 0;; t += 0.05) {
        double temperature = 20 + 5 * std::sin(t);
        tp.update("temperature", temperature);
        if (temperature > 22 && !hot) { tp.trigger("too hot", [](std::string const& path) { std::printf("saved %s\n", path.c_str()); }); }
        hot = temperature > 22;
        tp.poll(); // (sends, and runs the callbacks of the files written)
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
}
