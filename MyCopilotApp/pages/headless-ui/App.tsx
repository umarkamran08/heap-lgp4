// ADDED: this page gives no App.tsx; it mounts the page's ChatScreen.
// Provider set up as in the quickstart (CopilotKitProvider from /headless, runtimeUrl).
import { View } from "react-native";
import { CopilotKitProvider } from "@copilotkit/react-native/headless";
import { ChatScreen } from "./src/ChatScreen";
import { WeatherTool } from "./src/WeatherTool"; // HARNESS: added for this demo, not in the doc
import { Suggestions } from "./src/Suggestions";

const runtimeUrl = "http://10.0.2.2:8311/api/copilotkit"; // CHANGED: harness runtime for this page (emulator host 10.0.2.2)

export default function App() {
  return (
    <CopilotKitProvider runtimeUrl={runtimeUrl}>
      <View style={{ flex: 1, paddingTop: 32 }}>
        <Suggestions />
        <WeatherTool />{/* HARNESS: added for this demo, not in the doc */}
        <ChatScreen />
      </View>
    </CopilotKitProvider>
  );
}
