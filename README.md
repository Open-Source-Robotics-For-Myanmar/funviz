# $\color{#00c853}{\text{FunViz}}$

FunViz က ROS 2 robot data များကို browser ထဲတွင် 2D/3D ပုံဖော်ပြသည့် React application ဖြစ်သည်။ `rosbridge_server` မှတစ်ဆင့် ROS 2 နှင့် WebSocket ချိတ်ဆက်ပြီး map၊ LiDAR၊ odometry နှင့် TF data များကို renender လုပ်တယ်

## $\color{red}{\text{တပ်ဆင်ရန်လိုအပ်ချက်များ}}$

- Node.js နှင့် npm
- ROS 2 environment နှင့် `rosbridge_server` package
- Browser မှ ROS data ကြည့်ရန် robot သို့မဟုတ် simulator က ROS topic များ ထုတ်လွှင့်နေရမည်။
- firmware project များကို compile/upload လုပ်ရန် PlatformIO Core (`pio`) လိုအပ်သည်။ PlatformIO installer သည် သီးခြား Python environment ကို စီမံပေးသည်။

## $\color{red}{\text{FunViz တပ်ဆင်ခြင်း}}$

Terminal တစ်ခုတွင် repository directory သို့ဝင်ပြီး JavaScript dependencies များ တပ်ဆင်ပါ။

```bash
cd /home/zyme/ros_ws/funviz/src/funviz
npm install
```

## $\color{red}{\text{ROS 2 နှင့် rosbridge စတင်ခြင်း}}$

Terminal တစ်ခုတွင် ROS 2 ကို source လုပ်ပြီး WebSocket bridge ကို စတင်ပါ။ `humble` ကို အသုံးပြုနေသော ROS 2 distro အမည်ဖြင့် အစားထိုးပါ။

```bash
source /opt/ros/humble/setup.bash
ros2 launch rosbridge_server rosbridge_websocket_launch.xml
```

ပုံမှန်အားဖြင့် bridge သည် port `9090` တွင် အလုပ်လုပ်သည်။ FunViz နှင့် bridge သည် စက်မတူပါက project root ရှိ `.env.local` ထဲတွင် bridge URL သတ်မှတ်ပါ။

```dotenv
REACT_APP_ROSBRIDGE_URL=ws://192.168.1.20:9090
```

`192.168.1.20` ကို rosbridge စက်၏ IP ဖြင့် အစားထိုးပါ။

## $\color{red}{\text{FunViz ကို စတင်အသုံးပြုခြင်း}}$

အခြား terminal တစ်ခုတွင် project ကို စတင်ပြီး browser မှ `http://localhost:3000` ကို ဖွင့်ပါ။ `npm start` သည် React application နှင့် JSON data API နှစ်ခုလုံးကို စတင်ပေးသည်။

```bash
cd /home/zyme/ros_ws/funviz/src/funviz
npm start
```

`.env.local` ကို ပြင်ဆင်ပြီးပါက `npm start` ကို ပြန်စတင်ပါ။

ဖုန်း သို့မဟုတ် အခြားစက်မှ ဖွင့်လိုပါက server နှင့် စက်နှစ်ခုလုံးကို network တစ်ခုတည်းတွင် ချိတ်ထားပြီး `localhost` အစား server ၏ LAN IP ကို သုံးပါ။ ဥပမာ `http://192.168.1.20:3000`။ Shared JSON data API သည် port `3001` ကို သုံးသောကြောင့် firewall တွင် TCP `3000` နှင့် `3001` ကို ခွင့်ပြုထားရပါမည်။ API သည် server ပေါ်ရှိ `src/data/*.json` ဖိုင်များကို အသုံးပြုသဖြင့် browser တစ်ခုချင်းစီ၏ local storage မဟုတ်ဘဲ စက်အားလုံးက တူညီသော points နှင့် settings ကို မြင်ရပါမည်။

## $\color{red}{\text{firmware compile နှင့် upload အတွက် PlatformIO တပ်ဆင်ခြင်း}}$

Linux တွင် PlatformIO Core တပ်ဆင်ရန် အောက်ပါ command များကို run ပါ။ Installer သည် PlatformIO အတွက် သီးခြား Python environment ဖန်တီးပေးသည်။

```bash
cd /home/zyme/ros_ws/funviz/src/funviz
curl -fsSL -o /tmp/get-platformio.py https://raw.githubusercontent.com/platformio/platformio-core-installer/master/get-platformio.py
export PYTHONPATH=""
python3 /tmp/get-platformio.py
mkdir -p "$HOME/.local/bin"
ln -sf "$HOME/.platformio/penv/bin/pio" "$HOME/.local/bin/pio"
export PATH="$PATH:$HOME/.local/bin"
pio --version
```

Terminal အသစ်များတွင်လည်း `pio` command ရရှိစေရန် PATH ကို `~/.profile` ထဲသို့ ထည့်ပြီး လက်ရှိ terminal တွင် source လုပ်ပါ။

```bash
echo 'export PATH="$PATH:$HOME/.local/bin"' >> "$HOME/.profile"
source "$HOME/.profile"
pio --version
```

Windows အတွက် PlatformIO ၏ [တပ်ဆင်ခြင်းလမ်းညွှန်](https://docs.platformio.org/en/stable/core/installation/methods/installer-script.html) ကို ကြည့်ပါ။ PlatformIO ကို တပ်ဆင်ပြီးနောက် `pio --version` အောင်မြင်ကြောင်း စစ်ပြီးမှ FunViz ကို စတင်ပါ။

ESP32 default project သည် PlatformIO `espressif32` platform `8.0.0` နှင့် firmware ESP32 core `3.3.12` ကို သုံးသည်။ မူလ libraries များမှာ `bblanchon/firmwareJson@7.4.3`, `knolleary/PubSubClient@2.8.0`, `adafruit/Adafruit Unified Sensor@1.1.15`, နှင့် `adafruit/Adafruit NeoPixel@1.15.6` ဖြစ်သည်။ Programming session တွင် board နှင့် library များကို ပြင်နိုင်သည်။

## $\color{red}{\text{တပ်ဆင်မှုအခက်အခဲဖြေရှင်းခြင်း}}$

- Programming session တွင် PlatformIO မတွေ့ပါက `pio --version` စစ်ပါ။ မတွေ့ပါက PATH ပြင်ပြီး FunViz ကို ပြန်စတင်ပါ။
- `InvalidJSONFile: Could not load broken JSON` နှင့် `.platformio/packages/.../.piopm` ပြပါက အမှားထဲရှိ package directory ကို အမည်ပြောင်းထားပြီး Compile သို့မဟုတ် Upload ကို ထပ်လုပ်ပါ။ PlatformIO သည် package ကို ပြန်လည် download လုပ်မည်။ ဥပမာ `toolchain-xtensa-esp-elf` အတွက်—

```bash
mv "$HOME/.platformio/packages/toolchain-xtensa-esp-elf" \
  "$HOME/.platformio/packages/toolchain-xtensa-esp-elf.broken-$(date +%Y%m%d-%H%M%S)"
```

- Wi-Fi OTA upload လုပ်ရန် board တွင် firmwareOTA လက်ခံနိုင်သော firmware ကို USB မှတစ်ဆင့် အရင်တင်ထားရမည်။

## $\color{red}{\text{လုပ်ဆောင်ချက်များ}}$

- ROS 2 map၊ LiDAR point cloud၊ odometry နှင့် TF frame များကို visualizer ထဲတွင် ပြသသည်။
- Mouse ဖြင့် drag လုပ်၍ မြင်ကွင်းကို လှည့်နိုင်ပြီး scroll လုပ်၍ zoom ပြုလုပ်နိုင်သည်။ Touchscreen တွင် လက်တစ်ချောင်းဖြင့် လှည့်ခြင်း၊ လက်နှစ်ချောင်းဖြင့် zoom နှင့် လက်သုံးချောင်းဖြင့် pan ပြုလုပ်နိုင်သည်။
- `Go Pose` ကို ရွေးပြီး map ပေါ်တွင် drag လုပ်ကာ နေရာနှင့် ဦးတည်ရာ သတ်မှတ်၍ `/navigate_to_pose` action သို့ပို့နိုင်သည်။ Nav2 နှင့် rosbridge action support လိုအပ်သည်။
- `Create Point` ဖြင့် map ပေါ်တွင် အမည်ပေးထားသော position များ သိမ်းနိုင်သည်။ သိမ်းထားသော point ကို ရွေးလျှင် `/navigate_to_pose` သို့ပို့ပြီး `src/data/points.json` ထဲတွင် သိမ်းထားသည်။ တစ်ခုချင်းဖျက်ခြင်းနှင့် အားလုံးရှင်းခြင်းကိုလည်း ပြုလုပ်နိုင်သည်။
- Create Point, Virtual Wall, RMW topic နှင့် fixed frame settings များကို `src/data/points.json`, `src/data/virtual_walls.json` နှင့် `src/data/settings.json` ထဲတွင် သိမ်းသည်။ `npm start` သည် React app နှင့် JSON data API နှစ်ခုလုံးကို စတင်ပေးသည်။
- ဘယ်ဘက် panel မှ `Navigation`, `Mapping`, `Remapping` mode များကို `/change_mode` topic သို့ တောင်းဆိုနိုင်သည်။ ထို mode များကို လက်ခံကိုင်တွယ်ပေးမည့် ROS node သည် သီးခြားလိုအပ်သည်။
- Virtual joystick ဖြင့် `geometry_msgs/msg/Twist` command များကို ထုတ်လွှင့်နိုင်သည်။ အသုံးမပြုမီ velocity topic နှင့် robot ကိုက်ညီကြောင်း စစ်ဆေးပါ။
- `Blockly Programming` session တွင် Blockly workspace မှ `Motion` နှင့် `Control` category block များကို drag လုပ်၍ script တည်ဆောက်နိုင်သည်။ `Spin` ကို degree ဖြင့်၊ `Wait` ကို second ဖြင့် သတ်မှတ်နိုင်သည်။ `If / else` block သည် ပုံမှန် Boolean input ကို သုံးသည်။ `Motion` toolbox တွင် `src/data/points.json` မှ အမည်တပ်ထားသော `Go to` block များကို အလိုအလျောက် ပြသည်။ Workspace ကို browser `localStorage` ထဲတွင် သိမ်းသည်။ `Spin` အတွက် Nav2 `/spin` action လိုအပ်ပြီး `Wait` သည် ROS မချိတ်ထားလည်း အလုပ်လုပ်သည်။
- `Programming session` တွင် JavaScript canvas sketch နှင့် firmware C++ project များရေးသားနိုင်သည်။ firmware source ကို `src/main.cpp` အဖြစ်သုံးပြီး `Download project ZIP` မှ `platformio.ini`၊ board နှင့် pinned libraries များပါဝင်သော project ကို ရယူနိုင်သည်။ PlatformIO ဖြင့် compile လုပ်ခြင်းနှင့် USB သို့မဟုတ် ESP OTA ဖြင့် upload လုပ်ခြင်းလည်း ပါဝင်သည်။

## $\color{red}{\text{ROS topic များ}}$

မူလ topic အမည်များမှာ အောက်ပါအတိုင်းဖြစ်သည်။

| အသုံးပြုမှု | မူလ topic | Message type |
|---|---|---|
| Map | `/map` | `nav_msgs/msg/OccupancyGrid` |
| LiDAR scan | `/scan` | `sensor_msgs/msg/LaserScan` |
| Odometry | `/odom` | `nav_msgs/msg/Odometry` |
| TF | `/tf` | `tf2_msgs/TFMessage` |
| Static TF | `/tf_static` | `tf2_msgs/TFMessage` |
| Velocity command | `/cmd_vel` | `geometry_msgs/msg/Twist` |
| Initial pose | `/initialpose` | `geometry_msgs/msg/PoseWithCovarianceStamped` |
| Navigation path | `/plan` | `nav_msgs/msg/Path` |

`Advanced` ကိုဖွင့်ပြီး fixed frame နှင့် topic များကို ပြင်နိုင်သည်။ `Refresh available topics` ဖြင့် ROS မှ ရရှိနိုင်သော topic များကို ရှာဖွေပြီး `Apply topics` ဖြင့် အသုံးပြုမည့် topic များ သတ်မှတ်ပါ။ ရွေးချယ်မှုများကို `src/data/settings.json` ထဲတွင် သိမ်းထားသည်။

`Go Pose` ဖြင့် `/navigate_to_pose` သို့ goal ပို့နိုင်ပြီး `Initial Pose` ဖြင့် map ပေါ် drag လုပ်ကာ သတ်မှတ်ထားသော initial pose topic သို့ pose ပို့နိုင်သည်။ `Draw Path` တွင် map ပေါ် waypoint များနှိပ်ထည့်ပြီး `Send Path` ကိုနှိပ်ပါက `/follow_waypoints` action သို့ပို့သည်။

`Send Path` options တွင် loop count သတ်မှတ်နိုင်သည်။ `1` သည် path တစ်ကြိမ်သွားခြင်းဖြစ်ပြီး `Infinite` ကိုရွေးပါက အဆုံးမရှိ patrol လုပ်ရန် ရည်ရွယ်ထားသည်။ လုပ်ဆောင်နေစဉ် `Stop Path` ကိုနှိပ်၍ action ကို cancel လုပ်နိုင်သည်။

`Navigation path` topic မှ `nav_msgs/msg/Path` လက်ခံရရှိပါက လက်ရှိ ROS path ကို map ပေါ်တွင် cyan line ဖြင့် ပြသည်။ ပုံမှန် topic သည် `/plan` ဖြစ်ပြီး Advanced ထဲတွင် topic အမည်ကို ပြောင်းနိုင်သည်။

## $\color{red}{\text{အသုံးဝင်သော command များ}}$

```bash
# Development server
npm start

# Production build
npm run build

# Test runner
npm test
```

## $\color{red}{\text{အခက်အခဲဖြေရှင်းခြင်း}}$

- `DISCONNECTED` ပြနေပါက `rosbridge_websocket` စတင်ထားခြင်း၊ host/port မှန်ကန်ခြင်းနှင့် browser မှ server သို့ network ချိတ်ဆက်နိုင်ခြင်းကို စစ်ဆေးပါ။
- `WAITING FOR MAP` ပြနေပါက `Advanced` ထဲရှိ map topic ကို စစ်ဆေးပြီး ထို topic တွင် `nav_msgs/msg/OccupancyGrid` ထုတ်လွှင့်နေကြောင်း အတည်ပြုပါ။
- Map နှင့် robot frame များ တစ်နေရာတည်း မပေါ်ပါက `Fixed frame`၊ `/tf`၊ `/tf_static` နှင့် odometry topic များ မှန်ကန်ကြောင်း စစ်ဆေးပါ။
- Joystick command များသည် robot ကို ရွေ့စေနိုင်သည်။ လက်တွေ့ robot နှင့် ချိတ်မီ velocity topic ကို စစ်ဆေးပြီး လုံခြုံသော စမ်းသပ်ပတ်ဝန်းကျင်တွင်သာ အသုံးပြုပါ။



References:
- [package.json](./package.json)
- [ROS bridge connection](./src/context/RosContext.js)
- [Default ROS topics](./src/context/TopicsContext.js)
- [Visualizer and navigation controls](./src/App.js)
- [Operating modes and topic settings](./src/components/NavPanel.js)
- [Programming session](./src/pages/ProgrammingSession.js)
- [Blockly robot programming](./src/pages/RobotBlocksEditor.js)
- [PlatformIO Core installation](https://docs.platformio.org/en/stable/core/installation/methods/installer-script.html)
- [PlatformIO shell commands](https://docs.platformio.org/en/stable/core/installation/shell-commands.html)



-- TODO

- mode change အတွက် robot backend အသစ်ရေးရန်။(srv or topic?)
- **Warning:** JSON ဖိုင်များနှင့် PlatformIO job များကို local data API ကကိုင်တွယ်သည်။ `npm start` ဖြင့် app နှင့် API ကိုစတင်ပြီး PlatformIO Core ကို `PATH` ထဲတွင် ရရှိစေရမည်။ Wi-Fi upload အတွက် board တွင် OTA လက်ခံနိုင်သော firmware ကို ကြိုတင်တင်ထားရမည်။




```
TURTLEBOT3_MODEL=waffle ros2 launch turtlebot3_navigation2 navigation2.launch.py use_sim_time:=true params_file:=/home/zyme/ros_ws/funviz/src/funviz/nav2_virtual_walls.yaml
```
