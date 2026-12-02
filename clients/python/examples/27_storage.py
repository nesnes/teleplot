# 27. Storing on the robot (doc/storage.md): files in segments that make room for new ones, a slower history of one label, and files
# written only when something happens (what came just before, then just after).
import math
import time
from teleplot import Teleplot

tp = Teleplot(udp=("127.0.0.1", 47269), file=[
    Teleplot.File("logs").prefix("robot").splitEvery(Teleplot.minutes(10)).splitAt(Teleplot.MB(64)).quota(Teleplot.GB(2)).maxAge(Teleplot.days(7)),
    Teleplot.File("logs").prefix("history").take("heat", Teleplot.minutes(1)).maxAge(Teleplot.days(90)),
    Teleplot.File("logs/triggers").prefix("robot").onTrigger().before(Teleplot.minutes(1)).after(30).quota(Teleplot.GB(1)),
])
tp.telemetry("temperature").unit("°C").label("heat")

t, hot = 0.0, False
while True:
    temperature = 20 + 5 * math.sin(t)
    tp.update("temperature", temperature)
    if temperature > 22 and not hot:
        tp.trigger("too hot", lambda path: print("saved", path))
    hot = temperature > 22
    tp.poll()  # (sends, and runs the callbacks of the files written)
    t += 0.05
    time.sleep(0.1)
