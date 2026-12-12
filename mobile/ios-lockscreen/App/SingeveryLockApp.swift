// NO COMPILADO NI PROBADO. Escrito en Linux, sin Xcode. Ver mobile/ios-lockscreen/README.md.

import SwiftUI

@main
struct SingeveryLockApp: App {
    @StateObject private var demo = LyricsDemoController()

    var body: some Scene {
        WindowGroup {
            VStack(spacing: 16) {
                Text("Singevery Bloqueo")
                    .font(.title2.bold())
                Button(demo.running ? "Demo en curso" : "Iniciar demo de letra") {
                    Task { await demo.start() }
                }
                .disabled(demo.running)
                .buttonStyle(.borderedProminent)

                Button("Detener letra") {
                    Task { await demo.stop() }
                }
                .buttonStyle(.bordered)
            }
            .padding()
        }
    }
}
