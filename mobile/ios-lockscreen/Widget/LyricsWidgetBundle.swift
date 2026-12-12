// NO COMPILADO NI PROBADO. Escrito en Linux, sin Xcode. Ver mobile/ios-lockscreen/README.md.

import SwiftUI
import WidgetKit

@main
struct LyricsWidgetBundle: WidgetBundle {
    var body: some Widget {
        LyricsLiveActivity()
    }
}
