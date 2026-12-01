Pod::Spec.new do |s|
  s.name           = 'SquirmyMenus'
  s.version        = '1.0.0'
  s.summary        = 'Menus built from data for Squirmy'
  s.description    = 'A SwiftUI menu and context menu whose entries arrive as one prop, drawn inside an Expo UI Host.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '16.4', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoUI'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
