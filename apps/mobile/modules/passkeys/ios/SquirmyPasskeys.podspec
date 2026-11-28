Pod::Spec.new do |s|
  s.name            = 'SquirmyPasskeys'
  s.version         = '1.0.0'
  s.summary         = 'Native passkeys for Squirmy'
  s.description     = 'Bridges AuthenticationServices passkeys to the Squirmy iOS app.'
  s.license         = 'GPL-3.0-or-later'
  s.author          = 'Squirmy'
  s.homepage        = 'https://github.com/IsaacThoman/squirmy'
  s.platforms       = { :ios => '16.4', :tvos => '17.0' }
  s.swift_version   = '5.9'
  s.source          = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
