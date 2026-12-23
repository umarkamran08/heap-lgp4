// Weather tool and card added for this demo, not in the doc (HARNESS).
// The doc says to register a renderer for one of your tools, but gives no tool to do it with.
// The card is the WeatherCard of the Tool Call Rendering page. The temperature is sample data.
import { Text, View } from "react-native";
import { useFrontendTool } from "@copilotkit/react-native/headless";
import { z } from "zod";

export function WeatherTool() {
  useFrontendTool({
    name: "get_weather",
    description: "Get the current weather for a given location.",
    parameters: z.object({ location: z.string() }),
    handler: async () => ({ temperature: 68 }),
    render: ({ args, status, result }) => {
      if (status !== "complete") {
        return <Text>Checking the weather in {args.location ?? "..."}</Text>;
      }
      const weather = parseWeather(result);
      return (
        <View style={{ padding: 12, borderRadius: 12, backgroundColor: "#eef4ff" }}>
          <Text style={{ fontWeight: "600" }}>{args.location}</Text>
          <Text>{weather ? `${weather.temperature}°` : result}</Text>
        </View>
      );
    },
  });
  return null;
}

// The result arrives as a string. Parse it when your tool returns JSON.
function parseWeather(result: string): { temperature: number } | null {
  try {
    return JSON.parse(result);
  } catch {
    return null;
  }
}
