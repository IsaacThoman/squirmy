import ExpoModulesCore

/**
 * Native lists, given as data. JavaScript sends a list's sections and row ids (`setSnapshot`)
 * and what rows show (`updateItems`) as JSON, decoded here off the main thread, by the id it
 * gave the list's view (`listId`). iOS only: the module is empty on tvOS.
 */
public final class ListsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyLists")

#if os(iOS)
    AsyncFunction("setSnapshot") { (listId: String, json: String) in
      let snapshot = try JSONDecoder().decode(ListSnapshot.self, from: Data(json.utf8))
      DispatchQueue.main.async { ListRegistry.shared.setSnapshot(listId, snapshot) }
    }

    AsyncFunction("updateItems") { (listId: String, json: String) in
      let update = try JSONDecoder().decode(ItemsUpdate.self, from: Data(json.utf8))
      DispatchQueue.main.async { ListRegistry.shared.update(listId, update) }
    }

    /** The entries of a menu that asked for them as it opened (`onMenuRequest`). */
    AsyncFunction("provideMenu") { (request: Int, json: String) in
      let entries = (try? JSONDecoder().decode([MenuEntry].self, from: Data(json.utf8))) ?? []
      DispatchQueue.main.async { ListMenus.resolve(request, entries: entries) }
    }

    AsyncFunction("release") { (listId: String) in
      DispatchQueue.main.async { ListRegistry.shared.release(listId) }
    }

    /**
     * How far the list's `home` is below the top of its view right now, in points (negative once
     * scrolled past it), or null before it is laid out. Synchronous: read as a page is left, so
     * whatever is drawn from it starts from where the list is.
     */
    Function("homeShift") { (listId: String) -> Double? in
      ListRegistry.shared.shift(listId)
    }

    View(ListView.self) {
      Events("onAction", "onMove", "onMenuRequest", "onVisibleRange", "onRest")

      Prop("listId") { (view: ListView, id: String) in
        view.listId = id
      }

      Prop("theme") { (view: ListView, json: String) in
        if let theme = try? JSONDecoder().decode(ListTheme.self, from: Data(json.utf8)) { view.theme = theme }
      }

      Prop("headerMode") { (view: ListView, mode: String) in
        view.headerMode = mode
      }

      Prop("homeRequest") { (view: ListView, request: Int) in
        view.homeRequest = request
      }

      Prop("nowPlayingArtworkShown") { (view: ListView, shown: Bool) in
        view.nowPlayingArtworkShown = shown
      }

      Prop("layoutMode") { (view: ListView, mode: String) in
        view.layoutMode = mode
      }

      Prop("editing") { (view: ListView, editing: Bool) in
        view.editing = editing
      }

      Prop("covered") { (view: ListView, covered: Bool) in
        view.covered = covered
      }

      Prop("scrollEnabled") { (view: ListView, enabled: Bool) in
        view.scrollEnabled = enabled
      }

      Prop("fitsContent") { (view: ListView, fits: Bool) in
        view.fitsContent = fits
      }
    }

    /** React Native content inside a list (`ListSlot`): a page's header, a heading, a footer, or an overlay. */
    View(ListSlotView.self) {
      Prop("name") { (view: ListSlotView, name: String) in
        view.name = name
      }

      Prop("overlay") { (view: ListSlotView, overlay: Bool) in
        view.overlay = overlay
      }

      Prop("reveal") { (view: ListSlotView, reveal: [Double]?) in
        view.reveal = reveal
      }
    }
#endif
  }
}
