import "react-native-gesture-handler";

import { registerRootComponent } from "expo";
import { LogBox } from "react-native";

import App from "./App";
import { patchAndroidTimingAnimation } from "./utils/patchAndroidTimingAnimation";

patchAndroidTimingAnimation();
LogBox.ignoreLogs(["Require cycle:", "EasingNode"]);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
