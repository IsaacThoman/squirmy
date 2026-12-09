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
    OnCreate {
      DispatchQueue.main.async { ListZoom.install() }
    }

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

    /** Where a tile's cover is in the window, as `[x, y, width, height]`, while it is on screen; for the bench's scenarios. */
    AsyncFunction("tileFrame") { (listId: String, tile: String) -> [Double]? in
      guard let frame = ListRegistry.shared.existing(listId)?.view?.windowFrame(tile) else { return nil }
      return [frame.minX, frame.minY, frame.width, frame.height].map(Double.init)
    }.runOnQueue(.main)

    /** The tiles on screen, top to bottom, as `{ tile, item, frame }`; for the bench's scenarios. */
    AsyncFunction("visibleTiles") { (listId: String) -> [[String: Any]] in
      guard let view = ListRegistry.shared.existing(listId)?.view else { return [] }
      return view.visibleTiles().map { ["tile": $0.tile, "item": $0.item, "frame": [$0.frame.minX, $0.frame.minY, $0.frame.width, $0.frame.height].map(Double.init)] }
    }.runOnQueue(.main)

    /** Scrolls the list back to its top, as a tab tapped again does. */
    AsyncFunction("scrollToTop") { (listId: String, animated: Bool) in
      ListRegistry.shared.existing(listId)?.view?.scrollToTop(animated: animated)
    }.runOnQueue(.main)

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

      Prop("onScreen") { (view: ListView, shown: Bool?) in
        view.onScreen = shown ?? true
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

      Prop("textStep") { (view: ListView, step: Int?) in
        view.textStep = step ?? 0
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

    // The browse pages' controls, SwiftUI views placed in an Expo UI `Host` (`BrowseControls.swift`).
    View(TitleMenuView.self)
    View(BrowseButtonView.self)
    View(SortMenuView.self)
    View(SearchFieldView.self)
    View(GenreGridView.self)
#endif
  }
}
