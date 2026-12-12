// NO COMPILADO NI PROBADO. Escrito en Linux, sin Xcode. Ver mobile/ios-lockscreen/README.md.
//
// Atributos y estado de la Live Activity de la letra. Este archivo va en DOS
// targets (la app y la extensión de widget), por eso está en Shared/.

import ActivityKit
import Foundation

struct LyricsActivityAttributes: ActivityAttributes {
    /// Lo que no cambia durante la canción.
    var songTitle: String

    /// Lo que cambia con cada línea. Debe caber en el límite de ActivityKit (~4 KB).
    struct ContentState: Codable, Hashable {
        var line: String
        var next: String
        var translation: String
    }
}
