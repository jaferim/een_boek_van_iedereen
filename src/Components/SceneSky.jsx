import { useGSAP } from "@gsap/react";
import { useThree } from "@react-three/fiber";
import gsap from "gsap";
import { memo, useEffect, useMemo } from "react";
import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { noopRaycast } from "../utils/sceneUtils";

/**
 * Three.js Preetham Sky dome adapted for our overhead/orbiting camera by
 * mirroring the view ray vertically (`abs(direction.y)`) so downward-looking
 * shots display the full atmospheric sky gradient behind the floating clouds,
 * and fading in from the initial paper background when the intro starts.
 */
export const SceneSky = memo(
  ({
    started = false,
    replayKey = 0,
    turbidity = 2.2,
    rayleigh = 1.35,
    mieCoefficient = 0.004,
    mieDirectionalG = 0.82,
    sunElevation = 25,
    sunAzimuth = 140,
    cloudCoverage = 0.75,
    cloudDensity = 0.06,
    cloudElevation = 0,
    showSunDisc = true,
    tintColor = "#b86b6b",
    tintStrength = 0.71,
  }) => {
    const { invalidate } = useThree();

    const { sky, opacityUniform } = useMemo(() => {
      const skyObj = new Sky();
      skyObj.scale.setScalar(400);
      skyObj.frustumCulled = false;
      skyObj.renderOrder = -1;
      skyObj.raycast = noopRaycast;

      const uniforms = skyObj.material.uniforms;
      uniforms.uSkyOpacity = { value: 0 };
      uniforms.uSkyTintColor = { value: new THREE.Color("#b86b6b") };
      uniforms.uSkyTintStrength = { value: 0.71 };

      skyObj.material.transparent = true;
      skyObj.material.depthWrite = false;
      skyObj.material.fragmentShader = skyObj.material.fragmentShader
        .replace(
          "uniform float time;",
          "uniform float time;\n\t\tuniform float uSkyOpacity;\n\t\tuniform vec3 uSkyTintColor;\n\t\tuniform float uSkyTintStrength;",
        )
        .replace(
          "vec3 direction = normalize( vWorldPosition - cameraPosition );",
          "vec3 direction = normalize( vWorldPosition - cameraPosition );\n\t\t\tdirection.y = abs( direction.y );",
        )
        .replace(
          "gl_FragColor = vec4( texColor, 1.0 );",
          "float skyLum = dot( texColor, vec3( 0.2126, 0.7152, 0.0722 ) );\n\t\t\ttexColor = mix( texColor, uSkyTintColor * clamp( skyLum * 1.35 + 0.12, 0.25, 1.4 ), uSkyTintStrength );\n\t\t\tgl_FragColor = vec4( texColor, uSkyOpacity );",
        );
      skyObj.material.needsUpdate = true;

      return { sky: skyObj, opacityUniform: uniforms.uSkyOpacity };
    }, []);

    useEffect(() => {
      const uniforms = sky.material.uniforms;
      uniforms.turbidity.value = turbidity;
      uniforms.rayleigh.value = rayleigh;
      uniforms.mieCoefficient.value = mieCoefficient;
      uniforms.mieDirectionalG.value = mieDirectionalG;
      uniforms.cloudCoverage.value = cloudCoverage;
      uniforms.cloudDensity.value = cloudDensity;
      uniforms.cloudElevation.value = cloudElevation;
      uniforms.showSunDisc.value = showSunDisc ? 1 : 0;
      uniforms.uSkyTintColor.value.set(tintColor);
      uniforms.uSkyTintStrength.value = tintStrength;

      const phi = THREE.MathUtils.degToRad(90 - sunElevation);
      const theta = THREE.MathUtils.degToRad(sunAzimuth);
      uniforms.sunPosition.value.setFromSphericalCoords(1, phi, theta);
      invalidate();
    }, [
      sky,
      turbidity,
      rayleigh,
      mieCoefficient,
      mieDirectionalG,
      sunElevation,
      sunAzimuth,
      cloudCoverage,
      cloudDensity,
      cloudElevation,
      showSunDisc,
      tintColor,
      tintStrength,
      invalidate,
    ]);

    useEffect(() => {
      return () => {
        sky.geometry.dispose();
        sky.material.dispose();
      };
    }, [sky]);

    useGSAP(
      () => {
        const applyOpacity = (op) => {
          opacityUniform.value = op;
          sky.visible = op > 0.001;
          sky.material.transparent = op < 0.999;
          invalidate();
        };

        if (!started) {
          applyOpacity(0);
          return undefined;
        }

        applyOpacity(0);
        const fadeProxy = { opacity: 0 };
        const tween = gsap.to(fadeProxy, {
          opacity: 1,
          delay: 1.2,
          duration: 1.8,
          ease: "power2.inOut",
          onStart: () => applyOpacity(0.002),
          onUpdate: () => applyOpacity(fadeProxy.opacity),
          onComplete: () => applyOpacity(1),
        });

        return () => {
          tween.kill();
        };
      },
      {
        dependencies: [started, replayKey, sky, opacityUniform, invalidate],
        revertOnUpdate: true,
      },
    );

    return <primitive object={sky} />;
  },
);
