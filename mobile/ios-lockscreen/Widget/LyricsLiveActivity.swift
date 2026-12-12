// NO COMPILADO NI PROBADO. Escrito en Linux, sin Xcode. Ver mobile/ios-lockscreen/README.md.
//
// Vista de la Live Activity en la pantalla de bloqueo y en la Dynamic Island.
// Va en el target de la extensión de widget (junto con Shared/).

import ActivityKit
import SwiftUI
import WidgetKit

struct LyricsLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LyricsActivityAttributes.self) { context in
            // Pantalla de bloqueo / banner.
            VStack(alignment: .leading, spacing: 6) {
                Text(context.state.line)
                    .font(.title3.bold())
                    .foregroundStyle(.white)
                    .lineLimit(2)
                if !context.state.translation.isEmpty {
                    Text(context.state.translation)
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.85))
                        .lineLimit(2)
                }
                if !context.state.next.isEmpty {
                    Text(context.state.next)
                        .font(.footnote)
                        .foregroundStyle(.white.opacity(0.6))
                        .lineLimit(1)
                }
            }
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
            .activityBackgroundTint(Color.black.opacity(0.75))
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.line)
                        .font(.headline)
                        .lineLimit(2)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.translation)
                        .font(.subheadline)
                        .lineLimit(2)
                }
            } compactLeading: {
                Image(systemName: "music.mic")
            } compactTrailing: {
                Text(context.state.line)
                    .lineLimit(1)
                    .frame(maxWidth: 80)
            } minimal: {
                Image(systemName: "music.mic")
            }
        }
    }
}
