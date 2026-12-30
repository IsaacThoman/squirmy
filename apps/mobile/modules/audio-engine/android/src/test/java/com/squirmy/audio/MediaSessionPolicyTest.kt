package com.squirmy.audio

import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@UnstableApi
class MediaSessionPolicyTest {
  private val app = "com.squirmy.app"
  private val legacy = MediaSession.ControllerInfo.LEGACY_CONTROLLER_PACKAGE_NAME

  @Test fun media3CanLocateTheSessionBeforeItKnowsTheController() {
    assertTrue(MediaSessionPolicy.canLookup(false, legacy, -1, app))
    assertFalse(MediaSessionPolicy.canConnect(false, legacy, app))
    assertFalse(MediaSessionPolicy.canLookup(false, legacy, 123, app))
  }

  @Test fun onlyTrustedControllersAndTheAppCanConnect() {
    assertFalse(MediaSessionPolicy.canLookup(false, "other", -1, app))
    assertFalse(MediaSessionPolicy.canConnect(false, "other", app))
    assertTrue(MediaSessionPolicy.canLookup(true, "system", 123, app))
    assertTrue(MediaSessionPolicy.canConnect(true, "system", app))
    assertTrue(MediaSessionPolicy.canLookup(false, app, 123, app))
    assertTrue(MediaSessionPolicy.canConnect(false, app, app))
  }

  private fun itemCommands(shownId: String?, recentId: String?) = buildSet<Int> {
    MediaSessionPolicy.addItemCommands(shownId, recentId) { add(it) }
  }

  @Test fun aDisconnectedSavedEntryAllowsResumptionWithoutSkipCommands() {
    assertEquals(setOf(Player.COMMAND_SET_MEDIA_ITEM), itemCommands(null, "saved"))
  }

  @Test fun noSavedOrShownEntryOffersNoItemCommands() {
    assertTrue(itemCommands(null, null).isEmpty())
  }

  @Test fun aShownEntryKeepsItsItemAndSkipCommandsWithoutASavedEntry() {
    assertEquals(setOf(
      Player.COMMAND_SET_MEDIA_ITEM,
      Player.COMMAND_SEEK_TO_NEXT,
      Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
      Player.COMMAND_SEEK_TO_PREVIOUS,
      Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
    ), itemCommands("current", null))
  }
}
