Pod::Spec.new do |s|
  s.name           = 'SquirmyFolders'
  s.version        = '1.0.0'
  s.summary        = 'Folder listings for Squirmy'
  s.description    = 'Lists a folder with its file sizes off the main and JavaScript threads.'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '26.0', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
end
