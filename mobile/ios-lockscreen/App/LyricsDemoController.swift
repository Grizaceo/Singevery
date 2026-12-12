// NO COMPILADO NI PROBADO. Escrito en Linux, sin Xcode. Ver mobile/ios-lockscreen/README.md.
//
// Inicia la Live Activity y empuja una línea nueva cada STEP_SECONDS, con la
// misma letra de demo que el prototipo de Android (frases inventadas).

import ActivityKit
import Foundation

@MainActor
final class LyricsDemoController: ObservableObject {
    /// Igual que DemoLyrics.STEP_MS en Android (4 s).
    static let stepSeconds: UInt64 = 4

    static let lines = [
        "Primera línea de prueba",
        "Ahora cambia la letra en el bloqueo",
        "Cada cuatro segundos sube una línea",
        "La traducción va debajo, si está activada",
        "Y la siguiente se ve antes de cantarla",
        "Fin de la demo",
    ]

    static let translations = [
        "First test line",
        "Now the lyric changes on the lock screen",
        "Every four seconds a new line comes up",
        "The translation goes underneath, if enabled",
        "And the next one shows before you sing it",
        "End of the demo",
    ]

    @Published private(set) var running = false
    private var activity: Activity<LyricsActivityAttributes>?
    private var task: Task<Void, Never>?

    func start() async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        await stop()

        let attributes = LyricsActivityAttributes(songTitle: "Demo")
        let first = Self.state(at: 0)
        do {
            // Sin pushType: las actualizaciones salen de la app (en primer plano o
            // con audio activo). Ver README: presupuesto de actualizaciones de iOS.
            activity = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: first, staleDate: nil),
                pushType: nil
            )
        } catch {
            print("No se pudo iniciar la Live Activity: \(error)")
            return
        }

        running = true
        task = Task { [weak self] in
            for index in 1..<Self.lines.count {
                try? await Task.sleep(nanoseconds: Self.stepSeconds * 1_000_000_000)
                guard let self, !Task.isCancelled else { return }
                await self.activity?.update(
                    ActivityContent(state: Self.state(at: index), staleDate: nil)
                )
            }
            // Fin de la demo: la actividad queda visible con la última línea.
        }
    }

    func stop() async {
        task?.cancel()
        task = nil
        if let activity {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        activity = nil
        running = false
    }

    private static func state(at index: Int) -> LyricsActivityAttributes.ContentState {
        let next = index + 1 < lines.count ? lines[index + 1] : ""
        return .init(line: lines[index], next: next, translation: translations[index])
    }
}
