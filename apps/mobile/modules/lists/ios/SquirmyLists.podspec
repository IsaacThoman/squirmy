Pod::Spec.new do |s|
  s.name           = 'SquirmyLists'
  s.version        = '1.0.0'
  s.summary        = 'Native UIKit lists for Squirmy'
  s.description    = 'A UICollectionView list whose sections, rows, pinned headers and menus are given as data from JavaScript.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '16.4', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # Covers load through the same image cache as expo-image (`SDImageCache.shared`), so a cover
  # one has drawn is already there for the other.
  s.dependency 'SDWebImage'
  # A tile's cover is the source of expo-router's zoom transition (`LinkZoomExternalSources`, patched in).
  # The tvOS app links no ExpoRouter pod, and the zoom is iOS only.
  s.ios.dependency 'ExpoRouter' unless ENV['EXPO_TV'] == '1'
  # Song rows draw the playing bars with the audio engine's own layer (`PlayingBarsLayerView`).
  s.dependency 'SquirmyAudioEngine'

  s.source_files = '*.swift'
  s.test_spec 'Tests' do |tests|
    tests.platform = :ios, '16.4'
    tests.source_files = 'Tests/*.swift'
    tests.dependency 'SquirmyScrollEdges'
    tests.libraries = 'c++'
  end
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
